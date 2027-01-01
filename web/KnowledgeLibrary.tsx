import { topicLabels } from "./formatSchedule";
import { type ReactElement, useState } from "react";
import { pillars } from "../convex/domain/actions";
import { type Resource, resourcesFor } from "../convex/domain/library";

export function KnowledgeLibrary(): ReactElement {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<Resource>();
  return (
    <section aria-label="Knowledge library">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Browse ideas
      </button>
      {open && (
        <>
          <p>Browse without sending a message to Jack.</p>
          {pillars.map((pillar) => (
            <div key={pillar}>
              <h3>{topicLabels[pillar]}</h3>
              {resourcesFor(pillar).map((article) => (
                <div key={article.id}>
                  <button
                    type="button"
                    aria-expanded={selected === article}
                    onClick={() =>
                      select(selected === article ? undefined : article)
                    }
                  >
                    {article.title}
                  </button>
                  {selected === article && (
                    <article aria-label="Library article">
                      <p>{article.education}</p>
                      <h4>Something to try</h4>
                      <p>{article.suggestion}</p>
                      <h4>Example</h4>
                      <p>{article.example}</p>
                      <h4>Keep in mind</h4>
                      <p>{article.boundary}</p>
                      <h4>Sources</h4>
                      <ul>
                        {article.sources.map((s) => (
                          <li key={s.title + s.edition + s.section}>
                            {s.url ? (
                              <a href={s.url} target="_blank" rel="noreferrer">
                                {s.title}
                              </a>
                            ) : (
                              s.title
                            )}{" "}
                            ({s.edition}). {s.section}. {s.population}.
                          </li>
                        ))}
                      </ul>
                      <p>
                        Content reviewed{" "}
                        <time dateTime={article.reviewedOn ?? undefined}>
                          {article.reviewedOn}
                        </time>
                      </p>
                    </article>
                  )}
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
