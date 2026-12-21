import {
  CheckCircle2,
  Globe2,
  ShieldCheck,
  UserRound,
} from "lucide-react";

const features = [
  {
    icon: UserRound,
    title: "Start without signing up",
    description: "Open a PDF tool and get started. Create an account when you want account-based plan access.",
  },
  {
    icon: ShieldCheck,
    title: "Browser-first workflow",
    description:
      "Processing is designed to happen in your browser where supported, with server processing used when the tool requires it.",
  },
  {
    icon: CheckCircle2,
    title: "Five essential tools",
    description: "Merge, split and compress PDFs, convert PDF pages to JPG, or create PDFs from images.",
  },
  {
    icon: Globe2,
    title: "Work across devices",
    description:
      "Use iePDF from a modern browser on desktop, tablet or mobile.",
  },
];

export default function Features() {
  return (
    <section aria-labelledby="why-heading" className="bg-slate-50">
      <div className="mx-auto max-w-7xl px-5 py-14 sm:px-6 lg:py-16">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-sm font-semibold uppercase tracking-[0.18em] text-[#5B5CE2]">
            Built for everyday work
          </p>
          <h2
            id="why-heading"
            className="mt-2 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl"
          >
            Why choose iePDF?
          </h2>
          <p className="mt-3 text-base leading-7 text-slate-600 sm:text-lg">
            The essential PDF tasks you need, brought together in one simple workspace.
          </p>
        </div>

        <div className="mx-auto mt-10 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {features.map((feature) => {
            const Icon = feature.icon;
            return (
              <div
                key={feature.title}
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#F1F1FF] text-[#5B5CE2]">
                  <Icon size={24} aria-hidden="true" />
                </div>
                <h3 className="mt-5 text-lg font-bold text-slate-950">
                  {feature.title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-slate-600">
                  {feature.description}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
