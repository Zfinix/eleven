import { type ReactElement, useState } from "react";

import { type InstructionHit, instructionQuery } from "../engine/instructions";
import { t } from "../i18n";
import { errorMessage } from "../lib/guards";
import { useLoaded } from "../lib/useLoaded";
import { scrollbar, useTheme } from "../theme";
import { goTo } from "./actions";
import { HOVER, MONO_STYLE, TextButton, useBench } from "./parts";

/** Every analyzed instruction matching a mnemonic, operand or constant, each row opening the code at it. */
export function InstructionsView({ query }: { readonly query: string }): ReactElement {
  const { p } = useTheme();
  const bench = useBench();
  const { program, nameOf } = bench;
  const parsed = instructionQuery(query);
  const search = program.searchInstructions;
  const first = useLoaded(async () => (search && parsed ? search(parsed, null) : { hits: [], next: null }), `${program.id}:${query}:instructions`);
  const [more, setMore] = useState<{ readonly hits: readonly InstructionHit[]; readonly next: string | null; readonly failed: string | null } | null>(null);
  const status = (text: string, color: string): ReactElement => <div style={{ color, maxWidth: 560 }}>{text}</div>;
  const body = ((): ReactElement => {
    if (!search) return status(t("workbench.instructions.notThisEngine"), p.muted);
    if (first.kind === "loading") return status(t("workbench.instructions.searching"), p.muted);
    if (first.kind === "failed") return status(t("workbench.instructions.failed", { error: first.message }), p.error);
    const hits = [...first.value.hits, ...(more?.hits ?? [])];
    const next = more ? more.next : first.value.next;
    const loadMore = (): void => {
      if (!next || !parsed) return;
      void (async (): Promise<void> => {
        try {
          const page = await search(parsed, next);
          setMore({ hits: [...(more?.hits ?? []), ...page.hits], next: page.next, failed: null });
        } catch (err) {
          setMore({ hits: more?.hits ?? [], next, failed: errorMessage(err) });
        }
      })();
    };
    if (hits.length === 0 && !next) return status(t("workbench.instructions.none"), p.muted);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {hits.map((hit) => (
          <div key={hit.addr} onClick={() => goTo(bench, hit.addr)} role="link" style={{ display: "flex", alignItems: "center", gap: 12, height: 28, paddingLeft: 8, paddingRight: 8, borderRadius: 6, cursor: "pointer", hover: HOVER }}>
            <div style={{ flexShrink: 0, color: p.faint, ...MONO_STYLE }}>{hit.addr}</div>
            <div style={{ flexGrow: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: p.text, ...MONO_STYLE }}>{hit.text}</div>
            <div style={{ flexShrink: 0, color: p.call, ...MONO_STYLE }}>{hit.fn ? nameOf(hit.fn) : ""}</div>
          </div>
        ))}
        {more?.failed && status(t("workbench.instructions.failed", { error: more.failed }), p.error)}
        {next && (
          <div style={{ display: "flex", marginTop: 10 }}>
            <TextButton label={t("workbench.instructions.more")} tone="outline" onClick={loadMore} />
          </div>
        )}
      </div>
    );
  })();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 16, flexGrow: 1, minHeight: 0, overflow: "scroll", ...scrollbar(p) }}>
      <div style={{ color: p.text }}>{t("workbench.instructions.title", { query })}</div>
      {body}
      <div style={{ color: p.faint, fontSize: 11.5, maxWidth: 560 }}>{t("workbench.instructions.note")}</div>
    </div>
  );
}
