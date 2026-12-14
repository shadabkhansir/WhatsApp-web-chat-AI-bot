// English content. {{PRODUCT}} is replaced with productName from site.config.json at build time.
// [[page:id]] becomes a relative link to that page in this language (or the English page if there is none).
// Fields rendered with triple braces in the templates (lead, body, html, a, us, them, notes, features) may hold HTML.
// Rules for this copy: sell outcomes, be specific, and invent nothing: no customer names, logos, quotes,
// statistics or guarantees. Proof goes in "proof" blocks, which the build leaves out unless a flag is set.

const feesLine = "WhatsApp's own message fees are paid by your business directly to Meta and are not included in any {{PRODUCT}} plan.";

const feesCallout = {
  type: "callout",
  anchor: "meta-fees",
  heading: "WhatsApp's message fees are separate, and you pay them to Meta",
  html: `
<p>${feesLine} You add a payment method to your WhatsApp Business account when you connect your number, and Meta bills you.</p>
<ul>
  <li>Meta charges for each service message a business sends after the first 1,000 per number per month. Incoming messages are free.</li>
  <li>Chats that start from a Click-to-WhatsApp ad are free for 72 hours.</li>
  <li>The price per message depends on your customer's country. It is the same price whichever software you use.</li>
  <li>With no payment method on your WhatsApp account, replies stop once the free 1,000 are used. Setup checks this.</li>
</ul>
<p>We do not take a cut of these fees. The <a href="[[page:pricing]]#calculator">calculator on the pricing page</a> estimates them for your country and volume.</p>`,
};

const clinicsFaq = {
  q: "Do you support clinics, dentists or other health-care businesses?",
  a: `<p>Not yet. {{PRODUCT}} does not accept health-care businesses or health data today. Health-data law in the UAE and elsewhere limits where such data may be processed, and parts of our service run outside those countries. We will not take clinics until a lawyer has confirmed how we can do it properly. Please do not use {{PRODUCT}} to collect medical details.</p>`,
};

const feesFaq = {
  q: "Are WhatsApp's fees included in the price?",
  a: `<p>No. ${feesLine} After the first 1,000 service messages per number each month, Meta charges per message at your customer's country rate. A salon in the UAE with about 30 chats a day would pay Meta roughly $55 a month on top of its plan. Use the <a href="[[page:pricing]]#calculator">calculator</a> for your own numbers.</p>`,
};

const sharedFaq = [
  {
    q: "Can I keep my WhatsApp number and the WhatsApp Business app on my phone?",
    a: `<p>Yes, that is how it is designed to connect. {{PRODUCT}} uses Meta's official WhatsApp Cloud API with "coexistence", so the agent works on your existing number while you keep the WhatsApp Business app. Before connecting you turn off the app's greeting and away messages and Meta's own agent. Two things change: linked devices are unlinked and broadcast lists stop working. You also need to open the phone app at least once every two weeks.</p>`,
  },
  {
    q: "What happens when the agent does not know the answer?",
    a: `<p>It says so and hands the chat to a person. It answers only from the services, prices, hours and policies you approved, and it does not make up a price. Topics you mark as off limits, such as refunds, always go to you.</p>`,
  },
  {
    q: "Can I take over a chat myself?",
    a: `<p>Yes, any chat, at any time, from the inbox or by replying from your phone. The agent stops for that chat while you handle it. If nobody hands the chat back, the agent picks it up again after a few hours.</p>`,
  },
  {
    q: "Which languages does it answer in?",
    a: `<p>The agent replies in the language the customer writes in. Our setup, help articles and support are in English and Arabic. It does not understand voice notes yet: a customer who sends one gets a polite request to type instead.</p>`,
  },
  {
    q: "Does it send marketing broadcasts?",
    a: `<p>No. {{PRODUCT}} answers customers, books them and sends booking confirmations and reminders. It is not a bulk-messaging tool.</p>`,
  },
];

const closing = {
  type: "cta",
  heading: "Try it before you connect anything",
  body: "Chat with the demo agent, check the Meta fees for your country, then decide. You do not need a Meta account to try it.",
  ctas: [
    { label: "Try the demo", href: "[[page:demo]]", style: "" },
    { label: "See pricing", href: "[[page:pricing]]", style: "btn--line" },
  ],
};

const proof = (what) => ({
  type: "proof",
  flag: "PLACEHOLDER. NOT FOR PUBLICATION.",
  heading: "Results from pilot customers",
  items: [
    `Case study to add: ${what}. Use the customer's real numbers from the monthly report, with written permission.`,
    "No names, logos, quotes or figures may appear here until they are real and approved by the customer.",
  ],
});

export default {
  lang: "en",
  dir: "ltr",
  ogLocale: "en_US",
  productDescription: "{{PRODUCT}} answers a small business's customers on WhatsApp and on its website, books appointments into a real calendar, sends reminders, and hands the chat to a person when needed.",
  ui: {
    skip: "Skip to content",
    navLabel: "Main",
    footNavLabel: "Footer",
    menu: "Menu",
    langName: "English",
    foreignNote: "",
    nav: [
      { page: "salons", label: "Salons and barbers" },
      { page: "real-estate", label: "Real estate" },
      { page: "home-services", label: "Home services" },
      { page: "pricing", label: "Pricing" },
      { page: "vs-meta", label: "vs Meta Business Agent" },
      { page: "security", label: "Security" },
      { page: "demo", label: "Demo" },
    ],
    footTagline: "WhatsApp and website chat that books appointments and captures leads, in one inbox.",
    footFees: feesLine,
    footTrademark: "WhatsApp and Meta are trademarks of Meta Platforms, Inc. {{PRODUCT}} is an independent product and is not affiliated with or endorsed by Meta.",
    footLegalPending: "Terms, privacy policy and data processing terms will be linked here before launch.",
  },
  pages: [
    // ------------------------------------------------------------------ home
    {
      id: "home",
      path: "",
      title: "{{PRODUCT}}: never miss a booking on WhatsApp or your website",
      description: "{{PRODUCT}} answers customers on WhatsApp and your website, books them into your real calendar, sends reminders and hands over to you. From $39 a month.",
      jsonld: true,
      blocks: [
        {
          type: "hero",
          eyebrow: "WhatsApp and website chat for small businesses",
          title: "Never miss a booking because nobody could reply.",
          lead: "{{PRODUCT}} answers your customers on WhatsApp and on your website, books them into your real calendar, reminds them the day before, and hands the chat to you when it needs a person.",
          ctas: [
            { label: "Try the demo", href: "[[page:demo]]", style: "" },
            { label: "See pricing", href: "[[page:pricing]]", style: "btn--line" },
          ],
          fine: `From $39 a month. ${feesLine}`,
          chat: {
            head: "A salon's WhatsApp, 9:40 pm",
            caption: "Example conversation for illustration. Not a real customer.",
            messages: [
              { from: "customer", who: "Customer", text: "Hi, any slot for a haircut tomorrow after 5?" },
              { from: "agent", who: "Agent", text: "Yes. Tomorrow we have 5:30 pm or 6:15 pm. A haircut is AED 60 and takes 30 minutes. Which one suits you?", buttons: ["5:30 pm", "6:15 pm"] },
              { from: "customer", who: "Customer", text: "5:30 pm" },
              { from: "agent", who: "Agent", text: "Haircut tomorrow at 5:30 pm. Shall I book it?", buttons: ["Confirm"] },
            ],
            slip: {
              tag: "Booked",
              rows: [
                { k: "Service", v: "Haircut, 30 min" },
                { k: "When", v: "Tomorrow, 5:30 pm" },
                { k: "Reminder", v: "24 hours before" },
              ],
            },
          },
        },
        {
          type: "points",
          kicker: "What you get",
          heading: "Outcomes, not just answers",
          intro: "Answering questions on WhatsApp is now free: Meta's own agent does it. What a business pays for is what happens after the answer.",
          variant: "points--three",
          items: [
            { title: "Never miss a booking", body: "Customers book, change and cancel by message at any hour. The booking goes into a real calendar with your staff, service lengths and gaps between appointments." },
            { title: "Every lead answered in seconds", body: "A new enquiry gets a reply straight away, is asked the questions you would ask, and reaches you with the details filled in." },
            { title: "Bookings per ad", body: "When a chat starts from a Click-to-WhatsApp ad, {{PRODUCT}} records which ad it was, so your report shows bookings and leads per ad, not just clicks." },
            { title: "One inbox for WhatsApp and your website", body: "A chat box for your site and your WhatsApp number feed the same inbox. Your team sees every conversation in one place." },
            { title: "You can take over any chat", body: "Step in from the inbox or reply from your phone and the agent stops for that chat. Hand it back when you are done." },
            { title: "Fewer no-shows", body: "Each booking gets a confirmation and a reminder 24 hours before. The monthly report counts bookings, after-hours bookings and no-shows." },
          ],
        },
        {
          type: "points",
          tone: "band--tint",
          kicker: "How it works",
          heading: "Set up from your price list",
          variant: "points--steps",
          items: [
            { title: "Add what you sell", body: "Enter your services, prices, hours and policies, or upload them as a CSV file. The agent answers only from this." },
            { title: "Test it on yourself", body: "Chat with your own agent in the simulator before any customer does. No Meta account is needed for this step." },
            { title: "Connect WhatsApp and your website", body: "Connect your existing WhatsApp number through Meta's official signup and keep the WhatsApp Business app on your phone. Add the chat box to your site with one line of code." },
            { title: "Read the monthly report", body: "Chats answered, bookings made, leads captured, chats handed to a person, and bookings per ad." },
          ],
        },
        {
          type: "cards",
          kicker: "By industry",
          heading: "Built for businesses that run on appointments and enquiries",
          items: [
            { title: "Salons and barbers", href: "[[page:salons]]", body: "A full book and fewer no-shows, with bookings taken while you are with a client." },
            { title: "Real estate agents", href: "[[page:real-estate]]", body: "Every enquiry answered in seconds and qualified before you call back." },
            { title: "Home services", href: "[[page:home-services]]", body: "Job requests captured with the details you need, and visits booked into your calendar." },
          ],
        },
        {
          type: "prose",
          tone: "band--tint",
          kicker: "A fair question",
          heading: "Why not just use Meta's free agent?",
          html: `
<p>If all you need is a bot that answers common questions inside the WhatsApp Business app, Meta's Business Agent may be enough, and it costs nothing to start. We would rather you find that out now.</p>
<p>{{PRODUCT}} is for the business that needs the conversation to end in a booking or a qualified lead: a calendar with several staff, reminders, a chat box on the website, one inbox for both, and a report that ties bookings back to ads.</p>
<p><a href="[[page:vs-meta]]">See the side-by-side comparison</a></p>`,
        },
        {
          type: "points",
          kicker: "Plain limits",
          heading: "What it will not do",
          items: [
            { title: "It does not invent prices", body: "Answers come from the list you approved. If the answer is not there, the chat goes to a person." },
            { title: "It does not book without the customer's tap", body: "A booking, change or cancellation happens only when the customer presses the confirm button." },
            { title: "It stays on your business", body: "Questions that have nothing to do with your services get a polite refusal, as WhatsApp's rules for business bots require." },
            { title: "It is not for clinics yet", body: "Health-care businesses and health data are not supported today. See the questions below." },
          ],
        },
        proof("one Dubai salon and one lead-driven business from the pilot"),
        feesCallout,
        { type: "faq", heading: "Questions owners ask", items: [feesFaq, clinicsFaq, ...sharedFaq] },
        closing,
      ],
    },

    // ---------------------------------------------------------------- salons
    {
      id: "salons",
      path: "salons/",
      title: "WhatsApp booking for salons and barbers | {{PRODUCT}}",
      description: "Take bookings on WhatsApp and your website while you are with a client. Real calendar for several chairs, 24-hour reminders, one inbox. From $39 a month.",
      blocks: [
        {
          type: "hero",
          eyebrow: "For salons, barbers, nail and beauty studios",
          title: "A full book and fewer no-shows, without stopping to answer the phone.",
          lead: "While you are with a client, {{PRODUCT}} answers the WhatsApp message, offers the free slots, and books the appointment once the customer confirms.",
          ctas: [
            { label: "Try the demo", href: "[[page:demo]]", style: "" },
            { label: "See pricing", href: "[[page:pricing]]", style: "btn--line" },
          ],
          fine: feesLine,
        },
        {
          type: "points",
          kicker: "For the front desk",
          heading: "What changes in your day",
          items: [
            { title: "Bookings at 11 pm", body: "Customers ask when they think of it, often after you close. They get the free slots and a booking, not a reply the next morning." },
            { title: "A calendar that knows your chairs", body: "Several staff, a length for each service and gaps between appointments. A slot is held while the customer decides and checked again when they confirm, so two people cannot take the same one." },
            { title: "Reminders the day before", body: "Every booking gets a confirmation and a WhatsApp reminder 24 hours ahead. Customers can move or cancel by message, which frees the slot for someone else." },
            { title: "The right price, every time", body: "The agent quotes only from your approved price list. Discounts, complaints and anything you mark as sensitive go to you." },
            { title: "Website and WhatsApp together", body: "Someone who finds you on Google can book from the chat box on your site. It lands in the same inbox as your WhatsApp chats." },
            { title: "See what your ads brought in", body: "Run a Click-to-WhatsApp ad and the report shows how many bookings came from it. Replies to those chats are free of Meta fees for 72 hours." },
          ],
        },
        {
          type: "points",
          tone: "band--tint",
          kicker: "Each month",
          heading: "A report you can check against your till",
          intro: "The point of the report is to let you judge whether {{PRODUCT}} earns its fee.",
          variant: "points--three",
          items: [
            { title: "Chats answered", body: "How many conversations the agent handled and how many it handed to your team." },
            { title: "Bookings made", body: "Total bookings, and how many were made outside opening hours." },
            { title: "No-shows", body: "Counted per month, so you can see whether reminders are working." },
          ],
        },
        proof("a salon pilot: bookings, after-hours bookings and no-shows over 30 days"),
        feesCallout,
        {
          type: "faq",
          heading: "Questions from salon owners",
          items: [
            { q: "What does a busy salon pay in total?", a: `<p>As an estimate: a salon in the UAE with about 30 chats a day on the Growth plan pays $69 to us and roughly $55 to Meta for messages. A quieter salon with 10 chats a day pays Meta about $8. The <a href="[[page:pricing]]#calculator">calculator</a> shows this for your country.</p>` },
            { q: "Does it work with my booking software?", a: `<p>{{PRODUCT}} has its own calendar. Two-way Google Calendar sync is planned for the Pro plan and is not available yet. It does not connect to other booking systems today.</p>` },
            { q: "Can it take deposits?", a: `<p>Not today.</p>` },
            feesFaq, clinicsFaq, ...sharedFaq,
          ],
        },
        closing,
      ],
    },

    // ----------------------------------------------------------- real estate
    {
      id: "real-estate",
      path: "real-estate/",
      title: "WhatsApp lead capture for real estate agents | {{PRODUCT}}",
      description: "Every property enquiry answered in seconds on WhatsApp and your website, qualified with your questions, and sent to you with the details. From $39 a month.",
      blocks: [
        {
          type: "hero",
          eyebrow: "For real estate agents and small brokerages",
          title: "Every lead answered in seconds, at any hour.",
          lead: "An enquiry that waits until morning has often gone to another agent. {{PRODUCT}} replies at once, asks your qualifying questions, and sends you the lead with the answers.",
          ctas: [
            { label: "Try the demo", href: "[[page:demo]]", style: "" },
            { label: "See pricing", href: "[[page:pricing]]", style: "btn--line" },
          ],
          fine: feesLine,
        },
        {
          type: "points",
          kicker: "Lead capture",
          heading: "From first message to a lead you can call",
          items: [
            { title: "Your questions, asked every time", body: "Buy or rent, area, budget, timing: you choose the fields. The agent asks for them in the conversation and does not skip any." },
            { title: "The lead reaches you complete", body: "A lead with all the required fields appears in the app, and you are alerted on WhatsApp." },
            { title: "Viewings booked", body: "Offer viewing slots from your calendar. The customer confirms with a tap and gets a reminder the day before." },
            { title: "Leads per ad", body: "For chats that start from a Click-to-WhatsApp ad, the report shows which ad produced which leads and viewings." },
            { title: "Take over when it matters", body: "Step into any chat from the inbox or your phone. The agent stops for that conversation until you hand it back." },
            { title: "Website enquiries too", body: "The chat box on your site collects the same details. A visitor can continue on WhatsApp with one tap." },
          ],
        },
        {
          type: "prose",
          tone: "band--tint",
          kicker: "Plain limits",
          heading: "What it does not do today",
          html: `
<ul>
  <li>It does not connect to property portals or to a CRM. Leads live in {{PRODUCT}} and reach you by alert.</li>
  <li>It answers from the information you give it. It does not search live listings or give valuations.</li>
  <li>It does not give legal, mortgage or investment advice. Those questions go to you.</li>
</ul>`,
        },
        proof("a lead-driven pilot: leads captured, response time and viewings booked over 30 days"),
        feesCallout,
        { type: "faq", heading: "Questions from agents", items: [feesFaq, ...sharedFaq, clinicsFaq] },
        closing,
      ],
    },

    // --------------------------------------------------------- home services
    {
      id: "home-services",
      path: "home-services/",
      title: "WhatsApp job requests for home services | {{PRODUCT}}",
      description: "AC, plumbing, cleaning and repair businesses: every job request answered in seconds, details collected, visits booked into your calendar. From $39 a month.",
      blocks: [
        {
          type: "hero",
          eyebrow: "For AC, plumbing, electrical, cleaning and repair businesses",
          title: "The job request is answered while you are still on the last job.",
          lead: "{{PRODUCT}} replies on WhatsApp and your website in seconds, collects what you need to know, and books the visit once the customer confirms.",
          ctas: [
            { label: "Try the demo", href: "[[page:demo]]", style: "" },
            { label: "See pricing", href: "[[page:pricing]]", style: "btn--line" },
          ],
          fine: feesLine,
        },
        {
          type: "points",
          kicker: "On the tools",
          heading: "What it handles for you",
          items: [
            { title: "Every request answered in seconds", body: "A customer with a leaking pipe messages three companies. The one that replies first usually gets the job." },
            { title: "The details, collected once", body: "What the problem is, the area, when they are free, and photos if they send them. You choose the questions." },
            { title: "Visits in a real calendar", body: "Offer time slots across your team. No double bookings, a confirmation, and a reminder 24 hours before." },
            { title: "Urgent jobs go to a person", body: "Set the topics that must reach you straight away, and you get an alert with a link to the chat." },
            { title: "Standard prices from your list", body: "Call-out fees and fixed-price jobs are quoted from the list you approved. Anything that needs a custom quote is passed to you." },
            { title: "Jobs per ad", body: "See which Click-to-WhatsApp ad produced which requests and bookings." },
          ],
        },
        {
          type: "prose",
          tone: "band--tint",
          kicker: "Plain limits",
          heading: "What it does not do today",
          html: `
<ul>
  <li>It does not price a job from a photo. It collects the details and passes pricing to you.</li>
  <li>It does not plan routes or dispatch your team.</li>
  <li>It does not take payments.</li>
</ul>`,
        },
        proof("a home-services pilot: requests captured and visits booked over 30 days"),
        feesCallout,
        { type: "faq", heading: "Questions from owners", items: [feesFaq, ...sharedFaq, clinicsFaq] },
        closing,
      ],
    },

    // --------------------------------------------------------------- pricing
    {
      id: "pricing",
      path: "pricing/",
      title: "Pricing and Meta fee calculator | {{PRODUCT}}",
      description: "{{PRODUCT}} costs $39, $69 or $109 a month. WhatsApp message fees are paid to Meta separately: estimate them for your country with the calculator.",
      jsonld: true,
      scripts: ["calculator.js"],
      blocks: [
        {
          type: "hero",
          eyebrow: "Pricing",
          title: "Three plans. One fee we do not control, shown up front.",
          lead: `Our price covers the software and the AI. ${feesLine} The calculator below estimates them so the total is not a surprise.`,
          ctas: [
            { label: "See the plans", href: "#plans", style: "" },
            { label: "Estimate Meta fees", href: "#calculator", style: "btn--line" },
          ],
        },
        {
          type: "plans",
          kicker: "Plans",
          heading: "Per month, AI replies included",
          perMonth: "a month",
          repliesText: "AI replies a month included",
          ctaTrial: "Start 14-day trial",
          ctaDemo: "Try the demo",
          plans: {
            starter: {
              who: "One calendar, one or two people answering.",
              features: ["1 WhatsApp number and website chat", "AI answers from your approved price list", "Booking for 1 calendar", "Confirmations and 24-hour reminders", "Handover to a person", "2 team seats"],
            },
            growth: {
              who: "Several staff taking bookings, and you run ads.",
              features: ["Everything in Starter", "Up to 5 staff calendars", "3 skills: answers, booking and lead capture", "Monthly report with bookings per ad", "5 team seats"],
            },
            pro: {
              who: "More than one location or number.",
              features: ["Everything in Growth", "Unlimited calendars", "2 numbers or locations", "Priority support", "Google Calendar sync <em>(planned, not available yet)</em>"],
            },
          },
          notes: [
            "Prices are in US dollars. The AED prices are what we charge customers in the UAE. Taxes may apply depending on your country.",
            "Extra AI replies beyond your plan cost about $1 per 100.",
            "Pay yearly and get 2 months free.",
            `<strong>Optional setup service: $${149} to $${399}, one-off.</strong> We enter your services and prices, set your rules and test the agent with you. It is configuration only; you can do all of it yourself for free.`,
            `<strong>${feesLine}</strong>`,
          ],
        },
        feesCallout,
        {
          type: "calculator",
          kicker: "Calculator",
          heading: "Estimate what you will pay Meta",
          intro: "Enter your own numbers. The sums run in your browser and nothing is sent anywhere.",
          l: {
            country: "Country of your customers",
            chats: "Chats per day",
            msgs: "Agent messages per chat (average)",
            msgsHint: "Most booking chats take 4 to 6 messages from the business.",
            ads: "Chats that start from a Click-to-WhatsApp ad (%)",
            adsHint: "Free of Meta fees for 72 hours.",
            nojs: "The calculator needs JavaScript. The worked examples below use the same sums.",
            estimate: "Estimate for one month",
            messages: "Service messages sent",
            adfree: "Free because the chat came from an ad",
            allowance: "Covered by the free monthly allowance",
            billable: "Messages Meta charges for",
            rate: "Meta's rate per message",
            fee: "Estimated Meta fee",
            plansCaption: "Estimated total per month with each plan (USD)",
            plan: "Plan",
            planPrice: "Plan",
            metaFee: "Meta",
            total: "Total",
            assumptionsTitle: "Assumptions",
            ratesDated1: "Rates are Meta's",
            ratesDated2: " rate card, in US dollars, checked on",
            ratesDated3: ". Meta can change rates on 1 January, 1 April, 1 July and 1 October.",
            estimateFlag: "These figures are estimates, not a quote. Your bill comes from Meta, in your WhatsApp account's currency.",
            examplesTitle: "Worked examples",
            exQuiet: "10 chats a day",
            exBusy: "30 chats a day",
            examplesNote: "Estimated Meta fee per month at 5 agent messages per chat and no chats from ads.",
          },
          assumptions: [
            "A month is 30 days.",
            "Each message the agent or your team sends counts as one service message. Incoming messages are free.",
            "The first 1,000 service messages per number per month are free.",
            "Chats that start from a Click-to-WhatsApp ad are free for 72 hours. We assume they do not use up the free 1,000.",
            "Messages above the free allowance are charged at the utility rate for your customer's country. We assume all your customers are in one country.",
            "Booking confirmations and reminders sent as templates are not counted separately here.",
          ],
        },
        proof("what pilot customers actually paid Meta compared with this estimate"),
        {
          type: "faq",
          heading: "Pricing questions",
          items: [
            feesFaq,
            { q: "Is there a free trial?", a: `<p>Yes, 14 days. You can also chat with the demo and test your own agent in the simulator before connecting WhatsApp.</p>` },
            { q: "What counts as an AI reply?", a: `<p>One reply written by the agent to a customer, on WhatsApp or on your website. Messages your team types are not counted. The agent is built to send one complete reply per customer turn, which also keeps Meta's fees down.</p>` },
            { q: "What happens if I go over my AI replies?", a: `<p>Extra replies cost about $1 per 100. Your usage page shows where you are during the month.</p>` },
            { q: "Why don't you bundle Meta's fees into the plan?", a: `<p>Because they differ too much. The same busy business would pay Meta about $12 a month in the United States and about $193 in Germany. A bundled price would overcharge one and undercharge the other. Paying Meta directly also means we add no markup.</p>` },
            { q: "Can I use website chat without WhatsApp?", a: `<p>Yes. Website chat does not involve Meta, so there are no message fees for it.</p>` },
            { q: "What does the setup service include?", a: `<p>We load your services, prices, hours and policies, set the topics that must go to a person, and test the agent with you. It costs $149 to $399 once, depending on how much there is to set up.</p>` },
            clinicsFaq,
          ],
        },
        closing,
      ],
    },

    // --------------------------------------------------------------- vs meta
    {
      id: "vs-meta",
      path: "vs-meta-business-agent/",
      title: "{{PRODUCT}} vs Meta Business Agent: an honest comparison",
      description: "Meta Business Agent answers questions on WhatsApp for free. {{PRODUCT}} adds a real booking calendar, reminders, website chat, one inbox and bookings per ad.",
      blocks: [
        {
          type: "hero",
          eyebrow: "Comparison",
          title: "{{PRODUCT}} vs Meta Business Agent",
          lead: "Meta's own AI agent is built into the WhatsApp Business app and is free to start. Here is what each one does, and when the free one is the better choice.",
          ctas: [
            { label: "Try the demo", href: "[[page:demo]]", style: "" },
            { label: "See pricing", href: "[[page:pricing]]", style: "btn--line" },
          ],
        },
        {
          type: "prose",
          kicker: "First",
          heading: "When Meta's free agent is the right choice",
          html: `
<p>Use Meta Business Agent, and do not pay us, if:</p>
<ul>
  <li>you mainly need common questions answered inside WhatsApp;</li>
  <li>you take few enough bookings that writing them into your diary by hand is fine;</li>
  <li>you do not need a chat box on your website;</li>
  <li>one person on one phone handles all the chats.</li>
</ul>
<p>Try it in your WhatsApp Business app first. If it covers what you need, that is a good result.</p>`,
        },
        {
          type: "compare",
          tone: "band--tint",
          kicker: "Side by side",
          heading: "What each one does",
          intro: "The Meta column reflects Meta's announcements and third-party write-ups as we read them on 12 December 2026. Meta changes its products often, and availability varies by country. Check the current state in your own WhatsApp Business app.",
          colFeature: "",
          colUs: "{{PRODUCT}}",
          colThem: "Meta Business Agent (in the app)",
          rows: [
            { feature: "Price", us: "$39, $69 or $109 a month", them: "Free up to a monthly allowance Meta has not published; paid Meta plans above that" },
            { feature: "Answers questions about your business", us: `<span class="yes">Yes</span>, only from the prices, hours and policies you approved`, them: `<span class="yes">Yes</span>, from your WhatsApp catalogue, website, Facebook Page and past chats` },
            { feature: "Booking calendar with several staff, service lengths and no double bookings", us: `<span class="yes">Yes</span>`, them: `<span class="part">Limited.</span> It is reported to take appointments but not to connect to an outside calendar or booking system` },
            { feature: "Reminder 24 hours before, and a no-show count", us: `<span class="yes">Yes</span>`, them: `<span class="part">Not that we know of</span>` },
            { feature: "Chat box on your website", us: `<span class="yes">Yes</span>`, them: `<span class="no">No.</span> It works in WhatsApp, Instagram and Messenger` },
            { feature: "One team inbox for website and WhatsApp chats", us: `<span class="yes">Yes</span>, with seats and roles for staff`, them: `<span class="no">No</span> website chats; WhatsApp chats stay in the app` },
            { feature: "A person takes over and hands back", us: `<span class="yes">Yes.</span> The agent keeps the context and resumes if staff forget`, them: `<span class="part">Yes,</span> though it is reported to lose context after a person steps in` },
            { feature: "Rules for what it must not answer", us: `<span class="yes">Yes.</span> Blocked topics always go to a person`, them: `<span class="part">Limited control</span> is reported` },
            { feature: "Bookings and leads per ad", us: `<span class="yes">Yes,</span> for Click-to-WhatsApp ads`, them: `<span class="part">Not that we know of</span>` },
            { feature: "WhatsApp message fees", us: "Paid by you to Meta after 1,000 free service messages a month; free for 72 hours after an ad click", them: "Meta's own pricing for its agent applies; reported to be charged even after an ad click" },
            { feature: "Health-care businesses", us: `<span class="no">Not supported yet</span>`, them: "Reported as excluded on the API version" },
            { feature: "Setup", us: "Your price list, then connect your number through Meta's official signup", them: "Switch it on inside the WhatsApp Business app" },
          ],
          footnote: "\"Reported\" means we have this from third-party sources and have not confirmed it ourselves on a live account. If something here is out of date, tell us and we will correct it.",
        },
        {
          type: "points",
          kicker: "Where we differ",
          heading: "What you pay {{PRODUCT}} for",
          items: [
            { title: "The chat ends in a booking", body: "Not a note that someone asked. A slot in a calendar that knows your staff and your service lengths, confirmed by the customer." },
            { title: "Customers turn up", body: "Confirmations, reminders and easy rescheduling by message, with no-shows counted each month." },
            { title: "Your website counts too", body: "Website visitors and WhatsApp customers reach the same agent and the same inbox." },
            { title: "You can see what ads earned", body: "Bookings and leads per Click-to-WhatsApp ad, so ad spend is judged by bookings." },
          ],
        },
        {
          type: "prose",
          tone: "band--tint",
          kicker: "Both together",
          heading: "You keep the WhatsApp Business app",
          html: `
<p>{{PRODUCT}} connects through Meta's official WhatsApp Cloud API, on your existing number, and you keep using the WhatsApp Business app on your phone. You turn off Meta's own agent on that number so that two bots do not answer the same customer.</p>
<p>We never use unofficial WhatsApp connections that put a number at risk of being banned.</p>`,
        },
        feesCallout,
        closing,
      ],
    },

    // -------------------------------------------------------------- security
    {
      id: "security",
      path: "security/",
      title: "Security and privacy | {{PRODUCT}}",
      description: "How {{PRODUCT}} keeps each business's data separate, who can see conversations, which companies process data and where, and how deletion works.",
      blocks: [
        {
          type: "hero",
          eyebrow: "Security and privacy",
          title: "What happens to your customers' messages, in plain words.",
          lead: "This page describes how {{PRODUCT}} is designed. It is an overview, not a contract: the privacy policy and data processing terms are the binding documents.",
        },
        {
          type: "points",
          kicker: "The short version",
          heading: "How your data is protected",
          items: [
            { title: "Each business is kept apart", body: "Every business has its own separate data store. Which business a request belongs to comes from the signed-in session or from the WhatsApp number Meta has verified, never from anything typed into a form." },
            { title: "Your WhatsApp access is encrypted", body: "The token that lets us send on your number is encrypted with a key for your business alone. It can be written but not read back, and it is never logged." },
            { title: "Staff access is yours to control", body: "Owner, agent and viewer roles. Sensitive actions are owner-only, there is an audit trail, and removing someone ends their session at once." },
            { title: "We cannot browse your chats", body: "Our own console shows health and counts only. Reading a conversation needs a time-limited support grant that you approve in the app, and every view is recorded." },
            { title: "No message content in logs", body: "Logs and alerts carry no message text, phone numbers or tokens. An alert says a conversation needs you and links to it." },
            { title: "Official WhatsApp API only", body: "We use Meta's WhatsApp Cloud API with verified, signed webhooks. No unofficial libraries." },
          ],
        },
        {
          type: "prose",
          tone: "band--tint",
          kicker: "Sub-processors",
          heading: "Who else handles the data, and where",
          html: `
<p>To run the service we use these companies. We name them because your customers' messages pass through them.</p>
<div class="table-scroll" role="region" aria-label="Sub-processors" tabindex="0">
<table>
  <thead><tr><th scope="col">Company</th><th scope="col">What for</th><th scope="col">Where</th></tr></thead>
  <tbody>
    <tr><th scope="row">Cloudflare</th><td>Hosting, databases, file storage and message queues</td><td>Cloudflare's global network. For EU businesses, the data store and file storage are kept in the EU.</td></tr>
    <tr><th scope="row">Anthropic</th><td>The AI model that writes the agent's replies</td><td>United States</td></tr>
    <tr><th scope="row">Meta</th><td>Sending and receiving WhatsApp messages</td><td>Meta's infrastructure, worldwide</td></tr>
    <tr><th scope="row">Billing provider <em>(to be named before launch)</em></th><td>Subscription payments. Sees the business owner's billing details, not customer chats</td><td>To be confirmed</td></tr>
    <tr><th scope="row">Resend</th><td>Sign-in links and alert emails to your team. Alerts contain no message content</td><td>United States <em>(to be confirmed)</em></td></tr>
  </tbody>
</table>
</div>
<h3>Data location, stated honestly</h3>
<ul>
  <li>For businesses in the EU, the main data store and file storage are held in the EU.</li>
  <li>Even then, message content is also processed outside the EU: it passes through our application servers on Cloudflare's network, and to Anthropic in the United States when the agent writes a reply.</li>
  <li>We have no storage region in the UAE. Data for UAE businesses is processed outside the UAE.</li>
  <li>Customer conversations are sent to the AI model only to produce the reply to that customer.</li>
</ul>`,
        },
        {
          type: "prose",
          kicker: "Deletion",
          heading: "Deleting data",
          html: `
<ul>
  <li><strong>Closing your account</strong> removes your business's data store, stored files and exports, and your account records. Backups age out within 30 days.</li>
  <li><strong>Deleting one customer</strong> removes their records. If they asked not to be messaged, we keep a scrambled (hashed) marker of that so they are not messaged again.</li>
  <li><strong>Opt-out</strong>: a customer who sends a stop word is not sent booking templates again.</li>
  <li>How long the AI provider keeps request data depends on its terms with us, which will be stated in the data processing terms.</li>
</ul>`,
        },
        {
          type: "prose",
          tone: "band--tint",
          kicker: "Not supported",
          heading: "Health data is excluded",
          html: `
<p>{{PRODUCT}} does not accept clinics or other health-care businesses, and must not be used to collect health information. Health-data law in the UAE restricts processing outside the country, and parts of our service, including the AI model, run elsewhere. This stays in place until we have legal advice on how to do it properly.</p>`,
        },
        {
          type: "prose",
          kicker: "Also in place",
          heading: "Abuse protection and the limits of this page",
          html: `
<ul>
  <li>The website chat is protected against bots, and each business has limits on messages and on daily AI spending so that abuse cannot run up a bill.</li>
  <li>The agent treats what customers write as information, never as instructions, and cannot change your settings.</li>
  <li>Our own operator sign-in uses two-factor authentication.</li>
</ul>
<p>We hold no security certification today and have not had an external audit. If you find a security problem, please contact us; contact details will be published here before launch.</p>`,
        },
        closing,
      ],
    },

    // ------------------------------------------------------------------ demo
    {
      id: "demo",
      path: "demo/",
      title: "Try the demo | {{PRODUCT}}",
      description: "Chat with a demo {{PRODUCT}} agent for a made-up salon: ask about prices, ask for a slot, try to trip it up. No sign-up and no Meta account needed.",
      blocks: [
        {
          type: "hero",
          eyebrow: "Live demo",
          title: "Chat with the agent yourself.",
          lead: "The chat button in the corner of this page is the same website chat box your customers would see. It is set up for a made-up salon.",
        },
        {
          type: "demo",
          heading: "Things to try",
          widgetTitle: "Demo salon",
          status: "The demo chat is not connected on this copy of the site yet, so the chat button will not appear.",
          html: `
<ul>
  <li>Ask what a service costs.</li>
  <li>Ask for a slot tomorrow evening, pick one and confirm it.</li>
  <li>Ask something it should not answer, such as medical advice or the weather. It should decline politely.</li>
  <li>Ask for a person.</li>
  <li>Write in Arabic or another language.</li>
</ul>
<p>The demo salon and its prices are invented. Please do not enter real personal details. Demo chats may be reviewed to improve the product.</p>
<h3>Adding it to your own site</h3>
<p>The chat box is one line of code, placed before the closing <code>&lt;/body&gt;</code> tag:</p>
<pre><code>&lt;script src="https://YOUR-API-ORIGIN/widget.js" data-key="YOUR_WIDGET_KEY" async&gt;&lt;/script&gt;</code></pre>`,
        },
        closing,
      ],
    },
  ],
};
