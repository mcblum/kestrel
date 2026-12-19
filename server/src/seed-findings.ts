// Sample final-round data for the fake workspace's checkout review.
import type { RoundFindings } from '@kestrel/agent-contract/shared/round-findings';

export const checkoutReview: RoundFindings = {
  reviewer: 'Checkout reviewer', reviewerId: 'checkout-reviewer', at: 'checkout-verdict',
  round: 2, rounds: 2, verdict: 'findings', final: true,
  summary: 'The request cache removes the repeated lookup from most carts. I followed one cart through a price change, a slow promotion lookup and a retry after checkout. The retry now uses the original receipt, but two paths still disagree about which quote the customer accepted.',
  earlier: [
    { id: 'f1', brief: 'A retry could create a second receipt.', priority: 'high', status: 'fixed', commit: 'a17bc09' },
    { id: 'f2', brief: 'A checkout can mix two price lists.', priority: 'high', status: 'open', note: 'The new cache covers individual lines. The cart total still reads the live price list.' },
  ],
  findings: [
    {
      id: 'f2', since: 1, priority: 'high', blocking: true,
      brief: 'The amount on the payment confirmation can differ from the total on the last screen of checkout.',
      detail: 'A cart with a monthly plan and two add-ons reads the catalog three times. The new cache keeps each line stable, but the final total uses the currently published price list. If a promotion expires while the buyer is on the confirmation screen, the receipt contains the earlier line items and the later total.\n\nThe single-item test misses this because it calculates the total before the catalog changes. A two-item cart with an expiring promotion exercises both reads.',
      fix: 'Carry the accepted quote ID through payment and receipt creation. If that quote has expired, return the buyer to the confirmation screen with the updated total before charging.',
      question: 'How long should a buyer have to confirm a quote after the promotion ends?',
      refs: [{ path: 'src/checkout/confirm.ts', line: 48 }, { path: 'src/billing/receipts.ts', line: 72 }],
    },
    {
      id: 'f3', priority: 'medium', blocking: false,
      brief: 'Refreshing the checkout page drops the explanation for a price change, even though the updated amount survives.',
      detail: 'The first response includes both amounts and the reason for the adjustment. On refresh the page reconstructs the cart from its saved items. Only the latest amount is stored, so the banner disappears before the buyer has acknowledged it.',
      fix: 'Keep the prior total and the explanation on the pending quote until the buyer accepts the change.',
      question: 'Should acknowledging the change apply to this cart on every device?',
      refs: [{ path: 'src/checkout/restore-cart.ts', line: 116 }],
    },
    {
      id: 'f4', priority: 'low', blocking: false,
      brief: 'The timing chart counts cache hits and catalog reads together, making the rollout harder to evaluate.',
      detail: 'A checkout that serves all prices from memory looks the same in the histogram as one that waits for the pricing service. The aggregate can improve while the slowest uncached carts get worse.',
      fix: 'Record whether the quote was reused and keep the same latency buckets for both paths.',
      refs: [{ path: 'src/metrics/checkout.ts', line: 34 }],
    },
    {
      id: 'f5', priority: 'low', blocking: false,
      brief: 'The receipt email calls a promotional credit a refund before any money has changed hands.',
      fix: 'Use the same credit label on the receipt and the checkout confirmation.',
      question: 'Which label does support use with customers?', answer: 'Promotional credit.',
      refs: [],
    },
  ],
};
