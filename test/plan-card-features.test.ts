import { describe, expect, test } from "bun:test";
import { planCardFeatures } from "../apps/web/src/lib/payments/plan-card-features";

describe("plan cards", () => {
  test("say the amounts that are enforced, whatever Stripe's text says", () => {
    const written = [
      "Multivrs Mail (1,000 emails/mo, 1 domain, 3 mailboxes)",
      "Fast Data Transfer (100 GB egress)",
    ];
    expect(planCardFeatures("hobby", written)).toEqual([
      "Multivrs Mail (1,000 emails/mo, 1 domain, 1 mailbox)",
      "5 GB fast data transfer, 1 GB file storage",
      "2 Postgres databases, 1 GB each",
      "Multivrs Auth for 50,000 monthly users",
      "2M realtime messages a month",
    ]);
    expect(planCardFeatures("pro", ["50 GB Fast Data Transfer & Storage"])).toEqual([
      "250 GB fast data transfer, 100 GB file storage",
      "Database add-on: 3 databases, 10 GB each",
      "Multivrs Auth for 100,000 monthly users",
      "5M realtime messages a month",
    ]);
  });
});
