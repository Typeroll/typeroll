// The Site's open questions from its notebook, next to the handover
// checklist: what is still waiting for an answer before or after the
// handover. Rendered on the server from the first page of open questions;
// the Notebook area lists them all and answers them.

export interface OpenQuestion { id: string; text: string; asked_of?: string; page?: { id: string; title: string } | null }

export interface OpenQuestionsProps {
  siteId: string;
  questions: OpenQuestion[];
  /** More open questions than shown. */
  more: boolean;
  /** The heading level inside the card. */
  headingLevel?: 2 | 3;
}

export function openQuestionsHref(siteId: string): string {
  return `/app/sites/${encodeURIComponent(siteId)}/notebook?kind=question`;
}

export function OpenQuestions({ siteId, questions, more, headingLevel = 2 }: OpenQuestionsProps) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  return (
    <section className="card open-questions" data-open-questions aria-labelledby="open-questions-title">
      <Heading id="open-questions-title">Open questions <span className="muted text-sm">· {more ? `${questions.length}+` : questions.length}</span></Heading>
      {questions.length === 0
        ? <p className="muted text-sm" style={{ margin: 0 }}>No open questions in the notebook.</p>
        : <ul>
          {questions.map(question => (
            <li key={question.id} data-open-question={question.id}>
              {question.text}
              {(question.asked_of || question.page) && (
                <span className="open-questions__meta">
                  {question.asked_of ? `For ${question.asked_of}` : ''}{question.asked_of && question.page ? ' · ' : ''}
                  {question.page && <a href={`/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(question.page.id)}`}>{question.page.title || 'Page'}</a>}
                </span>
              )}
            </li>
          ))}
        </ul>}
      <p className="text-sm" style={{ margin: '0.75rem 0 0' }}><a href={openQuestionsHref(siteId)}>{questions.length ? 'Answer them in the notebook' : 'Open the notebook'}</a></p>
    </section>
  );
}
