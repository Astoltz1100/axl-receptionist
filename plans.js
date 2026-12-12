// Monthly plans. Prices match the Axl Agency marketing site.
export const PLANS = [
  {
    id: "starter", name: "Starter", price: 297, calls: 100, autoChase: false,
    tagline: "For solo owners who want every call answered.",
    features: ["100 AI-answered calls a month", "Appointment booking", "Lead capture with AI-drafted follow-ups", "Monthly performance report"],
  },
  {
    id: "growth", name: "Growth", price: 597, calls: 500, autoChase: true, popular: true,
    tagline: "For busy teams that want leads chased automatically.",
    features: ["500 AI-answered calls a month", "Everything in Starter", "Automatic lead chasing by text", "Report with AI recommendations"],
  },
  {
    id: "pro", name: "Pro", price: 1197, calls: 2000, autoChase: true,
    tagline: "For high-volume businesses and multiple staff.",
    features: ["2,000 AI-answered calls a month", "Everything in Growth", "Priority support", "Early access to new features"],
  },
];

export const getPlan = (id) => PLANS.find((p) => p.id === id) || PLANS[0];
