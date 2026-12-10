// A small, realistic mailbox for development and tests. Dates are relative to now so it always
// looks recent. Domains use the reserved .example TLD.
//
// What's in it, and what each part is meant to exercise later:
// - Lease renewal: a matter where a later email changes a fact (rent, deadline).
// - Insurance claim A-4471: one matter spread over two threads and two senders.
// - Flight UA 1234: a fact that's replaced by a schedule change.
// - Dentist reminder in spam: real mail to rescue.
// - Promos, newsletters, a social network: brand mail, several from one sender (bulk actions).
// - Order shipped: exact identifiers to search for (order and tracking numbers).

import type { MessageBody, ProviderMessage } from "../types";
import { FakeMailbox } from "./mailbox";

const DAY = 24 * 60 * 60 * 1000;

export function sampleMailbox(me: string, now = new Date()): FakeMailbox {
  const ago = (days: number) => new Date(now.getTime() - days * DAY);

  // One email: its id, what's special about it (everything else gets a typical value), and its body.
  const email = (
    id: string,
    m: Partial<ProviderMessage> & Pick<ProviderMessage, "from" | "subject" | "sentAt">,
    text: string,
  ): { message: ProviderMessage; body: MessageBody } => ({
    message: {
      providerMessageId: id,
      providerThreadId: `t-${id}`,
      internetMessageId: `<${id}@fake.example>`,
      to: [{ address: me }],
      cc: [],
      location: "inbox",
      providerTagNames: [],
      isRead: false,
      isStarred: false,
      hints: {},
      hasAttachments: false,
      snippet: text.slice(0, 100),
      ...m,
    },
    body: { text },
  });

  const landlord = { address: "dave.kim@maplecourt.example", name: "Dave Kim" };
  const shop = { address: "deals@northwind-shop.example", name: "Northwind Shop" };
  const shopUnsub = { url: "https://northwind-shop.example/unsub?u=123", oneClick: true };

  const messages = [
    // Lease renewal: offer, my question, then a correction.
    email(
      "m-001",
      {
        from: landlord,
        subject: "Lease renewal for 4B",
        sentAt: ago(12),
        providerThreadId: "t-lease",
      },
      "Hi, your lease for unit 4B ends January 31. The renewal rent will be $2,150/month for 12 months. " +
        "Please sign and return the renewal by December 20.",
    ),
    email(
      "m-002",
      {
        from: { address: me },
        to: [landlord],
        subject: "Re: Lease renewal for 4B",
        sentAt: ago(10),
        providerThreadId: "t-lease",
        location: "sent",
        isRead: true,
      },
      "Thanks Dave. $2,150 is a big jump from $1,950. Is there any flexibility on the rent?",
    ),
    email(
      "m-003",
      {
        from: landlord,
        subject: "Re: Lease renewal for 4B",
        sentAt: ago(3),
        providerThreadId: "t-lease",
      },
      "We can do $2,100/month. Since this took a few days, you now have until December 22 to sign. " +
        "The updated renewal form is attached.",
    ),

    // Insurance claim: confirmation from the company, then the adjuster in a separate thread.
    email(
      "m-004",
      {
        from: { address: "claims@harbor-insurance.example", name: "Harbor Insurance" },
        subject: "Claim A-4471 received",
        sentAt: ago(20),
        providerThreadId: "t-claim-1",
        isRead: true,
      },
      "We've received your claim A-4471 for water damage on November 18. An adjuster will contact you.",
    ),
    email(
      "m-005",
      {
        from: { address: "priya.shah@harbor-insurance.example", name: "Priya Shah" },
        subject: "Photos needed for your claim",
        sentAt: ago(6),
        providerThreadId: "t-claim-2",
      },
      "Hello, I'm the adjuster for claim A-4471. Could you send photos of the damaged ceiling and floor? " +
        "I can't move forward with the claim until I have them.",
    ),

    // Flight: booked, then rescheduled.
    email(
      "m-006",
      {
        from: { address: "noreply@unity-air.example", name: "Unity Air" },
        subject: "Booking confirmed: UA 1234 to Denver",
        sentAt: ago(30),
        providerThreadId: "t-flight",
        providerTagNames: ["Travel"],
        location: "archive",
        isRead: true,
      },
      "Your flight UA 1234 from Boston to Denver on December 19 departs at 6:15 AM. Confirmation code: KX7P2Q.",
    ),
    email(
      "m-007",
      {
        from: { address: "noreply@unity-air.example", name: "Unity Air" },
        subject: "Schedule change: UA 1234",
        sentAt: ago(2),
        providerThreadId: "t-flight",
        providerTagNames: ["Travel"],
      },
      "Your flight UA 1234 on December 19 now departs at 7:40 AM instead of 6:15 AM. Confirmation code: KX7P2Q.",
    ),

    // People.
    email(
      "m-008",
      {
        from: { address: "linda.r@fastmail.example", name: "Mom" },
        subject: "Dinner Sunday?",
        sentAt: ago(1),
      },
      "Are you coming for dinner on Sunday? Let me know by Friday so I know how much to cook.",
    ),
    email(
      "m-009",
      {
        from: { address: "sam.ortiz@acme-corp.example", name: "Sam Ortiz" },
        subject: "Q4 report draft: feedback by Friday",
        sentAt: ago(2),
        hasAttachments: true,
      },
      "Attached is the Q4 report draft. Can you review section 3 and send feedback by Friday?",
    ),

    // Real mail that landed in spam.
    email(
      "m-010",
      {
        from: { address: "frontdesk@brightsmile-dental.example", name: "BrightSmile Dental" },
        subject: "Appointment reminder: December 14 at 3:00 PM",
        sentAt: ago(4),
        location: "spam",
        hints: { providerSpam: true },
      },
      "This is a reminder of your cleaning appointment on December 14 at 3:00 PM. Reply C to confirm.",
    ),
    // Actual spam.
    email(
      "m-011",
      {
        from: { address: "winner@prize-center.example", name: "Prize Center" },
        subject: "You've WON a $1000 gift card!!!",
        sentAt: ago(1),
        location: "spam",
        hints: { providerSpam: true, bulk: true },
      },
      "Click here to claim your prize now before it expires!",
    ),

    // Brand mail: one shop sending a lot.
    email(
      "m-012",
      {
        from: shop,
        subject: "40% off everything",
        sentAt: ago(9),
        hints: { promotional: true, bulk: true },
        unsubscribe: shopUnsub,
        isRead: true,
      },
      "Shop the sale at Northwind. Unsubscribe anytime.",
    ),
    email(
      "m-013",
      {
        from: shop,
        subject: "Last chance: 40% off",
        sentAt: ago(6),
        hints: { promotional: true, bulk: true },
        unsubscribe: shopUnsub,
        isRead: true,
      },
      "Shop the sale at Northwind. Unsubscribe anytime.",
    ),
    email(
      "m-014",
      {
        from: shop,
        subject: "New arrivals you'll love",
        sentAt: ago(3),
        hints: { promotional: true, bulk: true },
        unsubscribe: shopUnsub,
      },
      "Shop the sale at Northwind. Unsubscribe anytime.",
    ),
    email(
      "m-015",
      {
        from: shop,
        subject: "Flash sale ends tonight",
        sentAt: ago(1),
        hints: { promotional: true, bulk: true },
        unsubscribe: shopUnsub,
      },
      "Shop the sale at Northwind. Unsubscribe anytime.",
    ),
    email(
      "m-016",
      {
        from: { address: "hello@dailydigest.example", name: "The Daily Digest" },
        subject: "Tuesday: 5 stories worth your time",
        sentAt: ago(1),
        hints: { bulk: true },
        unsubscribe: { mailto: "unsubscribe@dailydigest.example" },
      },
      "Today's top stories, curated for you.",
    ),
    email(
      "m-017",
      {
        from: { address: "notifications@linkup.example", name: "LinkUp" },
        subject: "You appeared in 5 searches this week",
        sentAt: ago(2),
        hints: { bulk: true },
        unsubscribe: { url: "https://linkup.example/settings/email", oneClick: false },
      },
      "See who's looking at your profile.",
    ),

    // Transactional.
    email(
      "m-018",
      {
        from: { address: "orders@northwind-shop.example", name: "Northwind Shop" },
        subject: "Your order #112-5590 has shipped",
        sentAt: ago(5),
        providerTagNames: ["Receipts"],
      },
      "Order #112-5590 is on its way. Tracking number: 1Z999AA10123456784. Estimated delivery: Friday.",
    ),
    email(
      "m-019",
      {
        from: { address: "alerts@cedar-bank.example", name: "Cedar Bank" },
        subject: "Your November statement is ready",
        sentAt: ago(8),
        isRead: true,
      },
      "Your November statement for account ending 0921 is ready to view in online banking.",
    ),
  ];

  return new FakeMailbox({ messages });
}
