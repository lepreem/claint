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

import type { MessageBody, ProviderMessage, ProviderTag } from "../types";
import { FakeMailbox } from "./mailbox";

const DAY = 24 * 60 * 60 * 1000;

const tags: ProviderTag[] = [
  { providerTagId: "tag-receipts", name: "Receipts", kind: "label" },
  { providerTagId: "tag-travel", name: "Travel", kind: "label" },
];

export function sampleMailbox(me: string, now = new Date()): FakeMailbox {
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  let n = 0;

  const msg = (
    m: Partial<ProviderMessage> & Pick<ProviderMessage, "from" | "subject" | "sentAt">,
    text: string,
  ): { message: ProviderMessage; body: MessageBody } => {
    n += 1;
    const id = `m-${String(n).padStart(3, "0")}`;
    return {
      message: {
        providerMessageId: id,
        providerThreadId: `t-${id}`,
        internetMessageId: `<${id}@fake.example>`,
        to: [{ address: me }],
        cc: [],
        location: "inbox",
        providerTagIds: [],
        isRead: false,
        isStarred: false,
        hints: {},
        hasAttachments: false,
        snippet: text.slice(0, 100),
        ...m,
      },
      body: { text },
    };
  };

  const landlord = { address: "dave.kim@maplecourt.example", name: "Dave Kim" };
  const shop = { address: "deals@northwind-shop.example", name: "Northwind Shop" };
  const shopUnsub = { url: "https://northwind-shop.example/unsub?u=123", oneClick: true };

  const messages = [
    // Lease renewal: offer, my question, then a correction.
    msg(
      { from: landlord, subject: "Lease renewal for 4B", sentAt: ago(12), providerThreadId: "t-lease" },
      "Hi, your lease for unit 4B ends January 31. The renewal rent will be $2,150/month for 12 months. " +
        "Please sign and return the renewal by December 20.",
    ),
    msg(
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
    msg(
      { from: landlord, subject: "Re: Lease renewal for 4B", sentAt: ago(3), providerThreadId: "t-lease" },
      "We can do $2,100/month. Since this took a few days, you now have until December 22 to sign. " +
        "The updated renewal form is attached.",
    ),

    // Insurance claim: confirmation from the company, then the adjuster in a separate thread.
    msg(
      {
        from: { address: "claims@harbor-insurance.example", name: "Harbor Insurance" },
        subject: "Claim A-4471 received",
        sentAt: ago(20),
        providerThreadId: "t-claim-1",
        isRead: true,
      },
      "We've received your claim A-4471 for water damage on November 18. An adjuster will contact you.",
    ),
    msg(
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
    msg(
      {
        from: { address: "noreply@unity-air.example", name: "Unity Air" },
        subject: "Booking confirmed: UA 1234 to Denver",
        sentAt: ago(30),
        providerThreadId: "t-flight",
        providerTagIds: ["tag-travel"],
        location: "archive",
        isRead: true,
      },
      "Your flight UA 1234 from Boston to Denver on December 19 departs at 6:15 AM. Confirmation code: KX7P2Q.",
    ),
    msg(
      {
        from: { address: "noreply@unity-air.example", name: "Unity Air" },
        subject: "Schedule change: UA 1234",
        sentAt: ago(2),
        providerThreadId: "t-flight",
        providerTagIds: ["tag-travel"],
      },
      "Your flight UA 1234 on December 19 now departs at 7:40 AM instead of 6:15 AM. Confirmation code: KX7P2Q.",
    ),

    // People.
    msg(
      { from: { address: "linda.r@fastmail.example", name: "Mom" }, subject: "Dinner Sunday?", sentAt: ago(1) },
      "Are you coming for dinner on Sunday? Let me know by Friday so I know how much to cook.",
    ),
    msg(
      {
        from: { address: "sam.ortiz@acme-corp.example", name: "Sam Ortiz" },
        subject: "Q4 report draft: feedback by Friday",
        sentAt: ago(2),
        hasAttachments: true,
      },
      "Attached is the Q4 report draft. Can you review section 3 and send feedback by Friday?",
    ),

    // Real mail that landed in spam.
    msg(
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
    msg(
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
    ...[9, 6, 3, 1].map((days, i) =>
      msg(
        {
          from: shop,
          subject: ["40% off everything", "Last chance: 40% off", "New arrivals you'll love", "Flash sale ends tonight"][i]!,
          sentAt: ago(days),
          hints: { promotional: true, bulk: true },
          unsubscribe: shopUnsub,
          isRead: i < 2,
        },
        "Shop the sale at Northwind. Unsubscribe anytime.",
      ),
    ),
    msg(
      {
        from: { address: "hello@dailydigest.example", name: "The Daily Digest" },
        subject: "Tuesday: 5 stories worth your time",
        sentAt: ago(1),
        hints: { bulk: true },
        unsubscribe: { mailto: "unsubscribe@dailydigest.example" },
      },
      "Today's top stories, curated for you.",
    ),
    msg(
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
    msg(
      {
        from: { address: "orders@northwind-shop.example", name: "Northwind Shop" },
        subject: "Your order #112-5590 has shipped",
        sentAt: ago(5),
        providerTagIds: ["tag-receipts"],
      },
      "Order #112-5590 is on its way. Tracking number: 1Z999AA10123456784. Estimated delivery: Friday.",
    ),
    msg(
      {
        from: { address: "alerts@cedar-bank.example", name: "Cedar Bank" },
        subject: "Your November statement is ready",
        sentAt: ago(8),
        isRead: true,
      },
      "Your November statement for account ending 0921 is ready to view in online banking.",
    ),
  ];

  return new FakeMailbox({ messages, tags });
}
