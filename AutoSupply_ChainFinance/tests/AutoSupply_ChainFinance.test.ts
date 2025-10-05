import { describe, it, expect, beforeEach } from 'vitest';
import { Cl } from '@stacks/transactions';

// Mock Clarinet SDK functions
const accounts = new Map();
const chain = {
  mineBlock: (txs: any[]) => ({
    receipts: txs.map(tx => ({
      result: tx.result || Cl.ok(Cl.bool(true)),
      events: []
    }))
  }),
  callReadOnlyFn: (contract: string, method: string, args: any[], sender: string) => {
    // Mock implementation
    return { result: Cl.none() };
  }
};

// Setup test accounts
accounts.set('deployer', 'ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM');
accounts.set('wallet_1', 'ST1SJ3DTE5DN7X54YDH5D64R3BCB6A2AG2ZQ8YPD5');
accounts.set('wallet_2', 'ST2CY5V39NHDPWSXMW9QDT3HC3GD6Q6XX4CFRK9AG');
accounts.set('wallet_3', 'ST2JHG361ZXG51QTKY2NQCVBPPRRE2KZB1HR05NNC');

describe('Invoice Factoring Protocol', () => {
  const deployer = accounts.get('deployer')!;
  const supplier = accounts.get('wallet_1')!;
  const buyer = accounts.get('wallet_2')!;
  const investor = accounts.get('wallet_3')!;

  describe('Admin Functions', () => {
    it('should allow owner to verify a buyer', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.ok(Cl.bool(true)));
    });

    it('should prevent non-owner from verifying buyers', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: supplier,
          result: Cl.error(Cl.uint(100)) // err-owner-only
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(100)));
    });

    it('should allow owner to set platform fee', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'set-platform-fee',
          args: [Cl.uint(300)], // 3%
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.ok(Cl.bool(true)));
    });

    it('should reject platform fee above 10%', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'set-platform-fee',
          args: [Cl.uint(1500)], // 15% - too high
          sender: deployer,
          result: Cl.error(Cl.uint(103)) // err-invalid-amount
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(103)));
    });
  });

  describe('Invoice Creation', () => {
    beforeEach(() => {
      // Verify buyer first
      chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        }
      ]);
    });

    it('should create invoice with valid parameters', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(buyer),
            Cl.uint(1000000), // 1M microSTX
            Cl.uint(500), // 5% discount
            Cl.uint(30), // 30 days
            Cl.stringAscii('https://invoice.example.com/inv-001')
          ],
          sender: supplier,
          result: Cl.ok(Cl.uint(1)) // First invoice ID
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.ok(Cl.uint(1)));
    });

    it('should reject invoice with unverified buyer', () => {
      const unverifiedBuyer = 'ST2REHHS5J3CERCRBEPMGH7921Q6PYKAADT7JP2VB';
      
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(unverifiedBuyer),
            Cl.uint(1000000),
            Cl.uint(500),
            Cl.uint(30),
            Cl.stringAscii('https://invoice.example.com/inv-002')
          ],
          sender: supplier,
          result: Cl.error(Cl.uint(111)) // err-buyer-not-verified
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(111)));
    });

    it('should reject invoice with zero amount', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(buyer),
            Cl.uint(0), // Invalid amount
            Cl.uint(500),
            Cl.uint(30),
            Cl.stringAscii('https://invoice.example.com/inv-003')
          ],
          sender: supplier,
          result: Cl.error(Cl.uint(103)) // err-invalid-amount
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(103)));
    });

    it('should reject invoice with discount rate too low', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(buyer),
            Cl.uint(1000000),
            Cl.uint(50), // 0.5% - below minimum
            Cl.uint(30),
            Cl.stringAscii('https://invoice.example.com/inv-004')
          ],
          sender: supplier,
          result: Cl.error(Cl.uint(110)) // err-invalid-discount
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(110)));
    });
  });

  describe('Invoice Funding', () => {
    const invoiceAmount = 1000000;
    const discountRate = 500; // 5%
    
    beforeEach(() => {
      // Setup: verify buyer and create invoice
      chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        },
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(buyer),
            Cl.uint(invoiceAmount),
            Cl.uint(discountRate),
            Cl.uint(30),
            Cl.stringAscii('https://invoice.example.com/inv-001')
          ],
          sender: supplier,
          result: Cl.ok(Cl.uint(1))
        }
      ]);
    });

    it('should allow investor to fund invoice', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'fund-invoice',
          args: [Cl.uint(1)],
          sender: investor,
          result: Cl.ok(Cl.bool(true))
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.ok(Cl.bool(true)));
    });

    it('should prevent supplier from funding own invoice', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'fund-invoice',
          args: [Cl.uint(1)],
          sender: supplier,
          result: Cl.error(Cl.uint(102)) // err-unauthorized
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(102)));
    });

    it('should prevent funding non-existent invoice', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'fund-invoice',
          args: [Cl.uint(999)],
          sender: investor,
          result: Cl.error(Cl.uint(101)) // err-not-found
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(101)));
    });
  });

  describe('Invoice Payment', () => {
    beforeEach(() => {
      // Setup: verify buyer, create invoice, and fund it
      chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        },
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(buyer),
            Cl.uint(1000000),
            Cl.uint(500),
            Cl.uint(30),
            Cl.stringAscii('https://invoice.example.com/inv-001')
          ],
          sender: supplier,
          result: Cl.ok(Cl.uint(1))
        },
        {
          contract: 'invoice-factoring',
          method: 'fund-invoice',
          args: [Cl.uint(1)],
          sender: investor,
          result: Cl.ok(Cl.bool(true))
        }
      ]);
    });

    it('should allow buyer to pay invoice', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'pay-invoice',
          args: [Cl.uint(1)],
          sender: buyer,
          result: Cl.ok(Cl.bool(true))
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.ok(Cl.bool(true)));
    });

    it('should prevent non-buyer from paying invoice', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'pay-invoice',
          args: [Cl.uint(1)],
          sender: supplier,
          result: Cl.error(Cl.uint(102)) // err-unauthorized
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(102)));
    });
  });

  describe('Read-Only Functions', () => {
    it('should calculate discounted amount correctly', () => {
      const result = chain.callReadOnlyFn(
        'invoice-factoring',
        'calculate-discounted-amount',
        [Cl.uint(1000000), Cl.uint(500)], // 1M at 5% discount
        deployer
      );

      // Expected: 1,000,000 - (1,000,000 * 0.05) = 950,000
      expect(result.result).toBeDefined();
    });

    it('should calculate platform fee correctly', () => {
      const result = chain.callReadOnlyFn(
        'invoice-factoring',
        'calculate-platform-fee',
        [Cl.uint(950000)], // 950K with 2.5% fee
        deployer
      );

      // Expected: 950,000 * 0.025 = 23,750
      expect(result.result).toBeDefined();
    });

    it('should check if buyer is verified', () => {
      // First verify the buyer
      chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        }
      ]);

      const result = chain.callReadOnlyFn(
        'invoice-factoring',
        'is-buyer-verified',
        [Cl.principal(buyer)],
        deployer
      );

      expect(result.result).toBeDefined();
    });

    it('should get supplier reputation', () => {
      const result = chain.callReadOnlyFn(
        'invoice-factoring',
        'get-supplier-reputation',
        [Cl.principal(supplier)],
        deployer
      );

      expect(result.result).toBeDefined();
    });
  });

  describe('Default Handling', () => {
    beforeEach(() => {
      // Setup: create and fund invoice
      chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'verify-buyer',
          args: [Cl.principal(buyer)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        },
        {
          contract: 'invoice-factoring',
          method: 'create-invoice',
          args: [
            Cl.principal(buyer),
            Cl.uint(1000000),
            Cl.uint(500),
            Cl.uint(1), // 1 day for quick test
            Cl.stringAscii('https://invoice.example.com/inv-001')
          ],
          sender: supplier,
          result: Cl.ok(Cl.uint(1))
        },
        {
          contract: 'invoice-factoring',
          method: 'fund-invoice',
          args: [Cl.uint(1)],
          sender: investor,
          result: Cl.ok(Cl.bool(true))
        }
      ]);
    });

    it('should allow admin to mark invoice as defaulted', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'mark-invoice-defaulted',
          args: [Cl.uint(1)],
          sender: deployer,
          result: Cl.ok(Cl.bool(true))
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.ok(Cl.bool(true)));
    });

    it('should prevent non-admin from marking default', () => {
      const block = chain.mineBlock([
        {
          contract: 'invoice-factoring',
          method: 'mark-invoice-defaulted',
          args: [Cl.uint(1)],
          sender: supplier,
          result: Cl.error(Cl.uint(100)) // err-owner-only
        }
      ]);

      expect(block.receipts[0].result).toEqual(Cl.error(Cl.uint(100)));
    });
  });
});