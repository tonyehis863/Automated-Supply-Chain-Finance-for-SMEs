;; Invoice Factoring Protocol
;; Automated Supply Chain Finance for SMEs

;; Constants
(define-constant contract-owner tx-sender)
(define-constant err-owner-only (err u100))
(define-constant err-not-found (err u101))
(define-constant err-unauthorized (err u102))
(define-constant err-invalid-amount (err u103))
(define-constant err-already-exists (err u104))
(define-constant err-invoice-funded (err u105))
(define-constant err-invoice-not-funded (err u106))
(define-constant err-invoice-expired (err u107))
(define-constant err-already-paid (err u108))
(define-constant err-insufficient-funds (err u109))
(define-constant err-invalid-discount (err u110))
(define-constant err-buyer-not-verified (err u111))

;; Data Variables
(define-data-var invoice-nonce uint u0)
(define-data-var platform-fee-rate uint u250) ;; 2.5% (250 basis points)
(define-data-var min-discount-rate uint u100) ;; 1% minimum
(define-data-var max-discount-rate uint u2000) ;; 20% maximum

;; Invoice status
(define-constant status-pending u1)
(define-constant status-funded u2)
(define-constant status-paid u3)
(define-constant status-defaulted u4)

;; Data Maps
(define-map invoices
    uint
    {
        supplier: principal,
        buyer: principal,
        invoice-amount: uint,
        discount-rate: uint, ;; in basis points (100 = 1%)
        funded-amount: uint,
        investor: (optional principal),
        status: uint,
        created-at: uint,
        due-date: uint,
        paid-at: (optional uint),
        metadata-url: (string-ascii 256)
    }
)

(define-map verified-buyers principal bool)
(define-map supplier-stats
    principal
    {
        total-invoices: uint,
        paid-invoices: uint,
        defaulted-invoices: uint,
        total-volume: uint
    }
)

(define-map investor-positions
    {investor: principal, invoice-id: uint}
    {
        amount-invested: uint,
        expected-return: uint,
        claimed: bool
    }
)

(define-map platform-earnings principal uint)

;; Read-only functions
(define-read-only (get-invoice (invoice-id uint))
    (map-get? invoices invoice-id)
)

(define-read-only (get-supplier-stats (supplier principal))
    (default-to
        {total-invoices: u0, paid-invoices: u0, defaulted-invoices: u0, total-volume: u0}
        (map-get? supplier-stats supplier)
    )
)

(define-read-only (is-buyer-verified (buyer principal))
    (default-to false (map-get? verified-buyers buyer))
)

(define-read-only (get-investor-position (investor principal) (invoice-id uint))
    (map-get? investor-positions {investor: investor, invoice-id: invoice-id})
)

(define-read-only (calculate-discounted-amount (invoice-amount uint) (discount-rate uint))
    (let
        (
            (discount (/ (* invoice-amount discount-rate) u10000))
        )
        (- invoice-amount discount)
    )
)

(define-read-only (calculate-platform-fee (amount uint))
    (/ (* amount (var-get platform-fee-rate)) u10000)
)

(define-read-only (get-current-nonce)
    (var-get invoice-nonce)
)

;; Admin functions
(define-public (verify-buyer (buyer principal))
    (begin
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (ok (map-set verified-buyers buyer true))
    )
)

(define-public (unverify-buyer (buyer principal))
    (begin
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (ok (map-set verified-buyers buyer false))
    )
)

(define-public (set-platform-fee (new-fee uint))
    (begin
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (asserts! (<= new-fee u1000) err-invalid-amount) ;; max 10%
        (ok (var-set platform-fee-rate new-fee))
    )
)

(define-public (set-discount-limits (min-rate uint) (max-rate uint))
    (begin
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (asserts! (< min-rate max-rate) err-invalid-discount)
        (var-set min-discount-rate min-rate)
        (ok (var-set max-discount-rate max-rate))
    )
)

;; Core functions
(define-public (create-invoice 
    (buyer principal)
    (invoice-amount uint)
    (discount-rate uint)
    (days-until-due uint)
    (metadata-url (string-ascii 256))
)
    (let
        (
            (invoice-id (+ (var-get invoice-nonce) u1))
            (current-time (unwrap-panic (get-stacks-block-info? time u0)))
            (due-date (+ current-time (* days-until-due u86400))) ;; days to seconds
            (supplier tx-sender)
        )
        (asserts! (is-buyer-verified buyer) err-buyer-not-verified)
        (asserts! (> invoice-amount u0) err-invalid-amount)
        (asserts! (>= discount-rate (var-get min-discount-rate)) err-invalid-discount)
        (asserts! (<= discount-rate (var-get max-discount-rate)) err-invalid-discount)
        
        (map-set invoices invoice-id
            {
                supplier: supplier,
                buyer: buyer,
                invoice-amount: invoice-amount,
                discount-rate: discount-rate,
                funded-amount: u0,
                investor: none,
                status: status-pending,
                created-at: current-time,
                due-date: due-date,
                paid-at: none,
                metadata-url: metadata-url
            }
        )
        
        (map-set supplier-stats supplier
            (merge
                (get-supplier-stats supplier)
                {
                    total-invoices: (+ (get total-invoices (get-supplier-stats supplier)) u1),
                    total-volume: (+ (get total-volume (get-supplier-stats supplier)) invoice-amount)
                }
            )
        )
        
        (var-set invoice-nonce invoice-id)
        (ok invoice-id)
    )
)

(define-public (fund-invoice (invoice-id uint))
    (let
        (
            (invoice (unwrap! (get-invoice invoice-id) err-not-found))
            (invoice-amount (get invoice-amount invoice))
            (discount-rate (get discount-rate invoice))
            (funded-amount (calculate-discounted-amount invoice-amount discount-rate))
            (platform-fee (calculate-platform-fee funded-amount))
            (net-amount (- funded-amount platform-fee))
            (investor tx-sender)
        )
        (asserts! (is-eq (get status invoice) status-pending) err-invoice-funded)
        (asserts! (not (is-eq investor (get supplier invoice))) err-unauthorized)
        
        ;; Transfer funds from investor to supplier (net of platform fee)
        (try! (stx-transfer? net-amount investor (get supplier invoice)))
        
        ;; Transfer platform fee
        (try! (stx-transfer? platform-fee investor contract-owner))
        
        ;; Update invoice
        (map-set invoices invoice-id
            (merge invoice
                {
                    funded-amount: funded-amount,
                    investor: (some investor),
                    status: status-funded
                }
            )
        )
        
        ;; Record investor position
        (map-set investor-positions
            {investor: investor, invoice-id: invoice-id}
            {
                amount-invested: funded-amount,
                expected-return: invoice-amount,
                claimed: false
            }
        )
        
        ;; Track platform earnings
        (map-set platform-earnings contract-owner
            (+ (default-to u0 (map-get? platform-earnings contract-owner)) platform-fee)
        )
        
        (ok true)
    )
)

(define-public (pay-invoice (invoice-id uint))
    (let
        (
            (invoice (unwrap! (get-invoice invoice-id) err-not-found))
            (buyer tx-sender)
            (invoice-amount (get invoice-amount invoice))
            (investor (unwrap! (get investor invoice) err-invoice-not-funded))
            (current-time (unwrap-panic (get-stacks-block-info? time u0)))
        )
        (asserts! (is-eq buyer (get buyer invoice)) err-unauthorized)
        (asserts! (is-eq (get status invoice) status-funded) err-invoice-not-funded)
        
        ;; Transfer payment from buyer to investor
        (try! (stx-transfer? invoice-amount buyer investor))
        
        ;; Update invoice status
        (map-set invoices invoice-id
            (merge invoice
                {
                    status: status-paid,
                    paid-at: (some current-time)
                }
            )
        )
        
        ;; Update investor position
        (map-set investor-positions
            {investor: investor, invoice-id: invoice-id}
            (merge
                (unwrap! (get-investor-position investor invoice-id) err-not-found)
                {claimed: true}
            )
        )
        
        ;; Update supplier stats
        (map-set supplier-stats (get supplier invoice)
            (merge
                (get-supplier-stats (get supplier invoice))
                {paid-invoices: (+ (get paid-invoices (get-supplier-stats (get supplier invoice))) u1)}
            )
        )
        
        (ok true)
    )
)

(define-public (mark-invoice-defaulted (invoice-id uint))
    (let
        (
            (invoice (unwrap! (get-invoice invoice-id) err-not-found))
            (current-time (unwrap-panic (get-stacks-block-info? time u0)))
        )
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (asserts! (is-eq (get status invoice) status-funded) err-invoice-not-funded)
        (asserts! (> current-time (get due-date invoice)) err-invoice-expired)
        
        ;; Update invoice status
        (map-set invoices invoice-id
            (merge invoice {status: status-defaulted})
        )
        
        ;; Update supplier stats
        (map-set supplier-stats (get supplier invoice)
            (merge
                (get-supplier-stats (get supplier invoice))
                {defaulted-invoices: (+ (get defaulted-invoices (get-supplier-stats (get supplier invoice))) u1)}
            )
        )
        
        (ok true)
    )
)

;; Helper function to get reputation score
(define-read-only (get-supplier-reputation (supplier principal))
    (let
        (
            (stats (get-supplier-stats supplier))
            (total (get total-invoices stats))
            (paid (get paid-invoices stats))
            (defaulted (get defaulted-invoices stats))
        )
        (if (is-eq total u0)
            u0
            (/ (* paid u10000) total) ;; Return basis points (100% = 10000)
        )
    )
)

;; Emergency function
(define-public (withdraw-platform-earnings)
    (let
        (
            (earnings (default-to u0 (map-get? platform-earnings contract-owner)))
        )
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (asserts! (> earnings u0) err-insufficient-funds)
        
        (map-set platform-earnings contract-owner u0)
        (ok earnings)
    )
)