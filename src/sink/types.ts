/** Sink tier types, kept apart from the adapter registry so adapters never import it (no cycle). */
export type SinkLine = { name: string; qty: number; note: string; line_total: string };
export type SinkOrder = {
  shop_name: string;
  table_label: string;
  /** Short code the customer sees and can say to the waiter. */
  ref: string;
  lines: SinkLine[];
  total: string;
  placed_at: Date;
  test?: boolean;
};

export interface OrderSink {
  /** Deliver or throw SinkDeliveryError. Must never put a secret in the error. */
  send(target: string, order: SinkOrder): Promise<void>;
}

/** Safe to log: carries a reason, never a token or URL. */
export class SinkDeliveryError extends Error {
  constructor(public readonly reason: string) {
    super(`order sink delivery failed: ${reason}`);
  }
}
