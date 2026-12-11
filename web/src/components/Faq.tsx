import { useEffect, useRef, useState } from "react";
import type { Faq } from "../api/types";
import { Button } from "./ui";

/** Accessible accordion built on native <details>/<summary> (keyboard and screen-reader support for free). */
export function FaqList({ items }: { items: Faq[] }) {
  return (
    <div className="faq">
      {items.map((f) => (
        <details key={f.question}>
          <summary>{f.question}</summary>
          <p>{f.answer}</p>
        </details>
      ))}
    </div>
  );
}

/** Platform questions every buyer has, shown on every service page. */
export function bookingFaq(providerName: string, deliveryDays: number): Faq[] {
  return [
    {
      question: "What happens to my credits when I request this service?",
      answer: `The price is reserved from your balance and held in escrow. ${providerName} can see it's there, but can't receive it until you accept the delivery, or 7 days pass after it without a response from you.`,
    },
    {
      question: `When does ${providerName} get paid?`,
      answer: "When you accept the delivered work. If you don't accept it, ask for changes or open a dispute within 7 days of the delivery, payment is released automatically. Until then the credits stay in escrow, and you can see their status on the task page at any time.",
    },
    {
      question: "What if I'm not happy with the delivery?",
      answer: "Ask for changes first: the task goes back to the provider with your notes. If you still can't agree, open a dispute and an admin reviews the task timeline and decides whether the credits go to the provider or back to you.",
    },
    {
      question: "Can I cancel?",
      answer: "Yes, before work starts. Cancelled or declined requests are refunded in full. Once work is in progress, only the provider can cancel (and you're refunded), or either of you can open a dispute.",
    },
    {
      question: "How long will it take?",
      answer: `${providerName} estimates ${deliveryDays} day${deliveryDays === 1 ? "" : "s"} once they start. You'll get a notification at each step.`,
    },
    {
      question: "Can I buy more credits?",
      answer: "No. Kaushal Credits have no cash value and can't be bought, sold or withdrawn. You earn them by offering your own services to the community.",
    },
  ];
}

const MAX_FAQS = 10;
const SUGGESTIONS = [
  "What do you need from me to get started?",
  "How many revisions are included?",
  "What exactly will I receive?",
  "What is not included?",
];

interface Row extends Faq {
  key: string;
}

let nextKey = 0;
const toRows = (faqs: Faq[]): Row[] => faqs.map((f) => ({ ...f, key: `faq-${nextKey++}` }));

/**
 * Editor for a listing's FAQs. `errors` are API field errors keyed like "faqs.2.answer" (indexes refer to the
 * submitted list, i.e. after blank rows are dropped — see `submittable`).
 */
export function useFaqEditor(initial: Faq[]) {
  const [rows, setRows] = useState<Row[]>(() => toRows(initial));
  /** The FAQs to send, plus a map from submitted index to row key for placing server errors. */
  const submittable = () => {
    const kept = rows
      .map((r) => ({ key: r.key, question: r.question.trim(), answer: r.answer.trim() }))
      .filter((r) => r.question || r.answer); // forgive completely empty rows
    return { faqs: kept.map(({ question, answer }) => ({ question, answer })), keys: kept.map((r) => r.key) };
  };
  return { rows, setRows, submittable };
}

export function FaqEditor({ editor, errors, submittedKeys }: {
  editor: ReturnType<typeof useFaqEditor>;
  errors: Record<string, string>;
  submittedKeys: string[];
}) {
  const { rows, setRows } = editor;
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const container = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    if (!focusKey) return;
    container.current?.querySelector<HTMLInputElement>(`[data-faq-key="${focusKey}"]`)?.focus();
    setFocusKey(null);
  }, [focusKey]);

  const add = (question = "") => {
    const [row] = toRows([{ question, answer: "" }]);
    setRows([...rows, row!]);
    setFocusKey(row!.key);
  };
  const update = (key: string, patch: Partial<Faq>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const remove = (key: string) => setRows(rows.filter((r) => r.key !== key));
  const move = (index: number, delta: -1 | 1) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    next.splice(index + delta, 0, row!);
    setRows(next);
  };
  const errorFor = (key: string, field: "question" | "answer") => {
    const i = submittedKeys.indexOf(key);
    return i >= 0 ? errors[`faqs.${i}.${field}`] : undefined;
  };
  const unused = SUGGESTIONS.filter((q) => !rows.some((r) => r.question.trim().toLowerCase() === q.toLowerCase()));

  return (
    <fieldset className="faq-editor stack" ref={container}>
      <legend className="label">Frequently asked questions <span className="muted small">(optional · {rows.length} of {MAX_FAQS})</span></legend>
      <p className="hint muted small" style={{ margin: 0 }}>
        Answer what clients usually ask before booking. Your answers become part of what the client agrees to when they request this service.
      </p>
      {errors.faqs && <span className="error small" role="alert">{errors.faqs}</span>}

      {rows.map((r, i) => {
        const qErr = errorFor(r.key, "question");
        const aErr = errorFor(r.key, "answer");
        return (
          <div key={r.key} className="faq-row">
            <div className="row-between">
              <span className="small muted">Question {i + 1}</span>
              <div className="row" style={{ gap: 2 }}>
                <Button type="button" tone="ghost" size="sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move question ${i + 1} up`}>↑</Button>
                <Button type="button" tone="ghost" size="sm" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`Move question ${i + 1} down`}>↓</Button>
                <Button type="button" tone="ghost" size="sm" onClick={() => remove(r.key)} aria-label={`Remove question ${i + 1}`}>Remove</Button>
              </div>
            </div>
            <label className="visually-hidden" htmlFor={`${r.key}-q`}>Question {i + 1}</label>
            <input id={`${r.key}-q`} data-faq-key={r.key} className="input" placeholder="e.g. Do you include source files?" maxLength={200}
              value={r.question} aria-invalid={qErr ? true : undefined} onChange={(e) => update(r.key, { question: e.target.value })} />
            {qErr && <span className="error small">{qErr}</span>}
            <label className="visually-hidden" htmlFor={`${r.key}-a`}>Answer {i + 1}</label>
            <textarea id={`${r.key}-a`} className="textarea" style={{ minHeight: 72 }} placeholder="Your answer" maxLength={1000}
              value={r.answer} aria-invalid={aErr ? true : undefined} onChange={(e) => update(r.key, { answer: e.target.value })} />
            {aErr && <span className="error small">{aErr}</span>}
          </div>
        );
      })}

      {rows.length < MAX_FAQS && (
        <div className="stack-sm">
          <div><Button type="button" tone="secondary" size="sm" onClick={() => add()}>+ Add a question</Button></div>
          {unused.length > 0 && (
            <div className="row small" style={{ gap: 6 }}>
              <span className="muted">Common questions:</span>
              {unused.map((q) => (
                <button key={q} type="button" className="chip" onClick={() => add(q)}>{q}</button>
              ))}
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}
