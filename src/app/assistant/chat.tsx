"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { BarChart3, FileSearch, Globe, History, LayoutList, LoaderCircle, Mail, Plus, Search, SendHorizontal, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/dialog";
import { BrandMark } from "@/components/shell/brand";
import { askAssistant } from "./actions";
import { ReplyView } from "./results";
import { loadConversations, newId, saveConversations, titleOf, type ChatMessage, type Conversation } from "./store";
import Link from "next/link";
import { useSelection } from "./selection";

/** Commandes rapides : elles REMPLISSENT la zone de saisie (rien n'est lancé tant que vous n'envoyez pas). */
const QUICK: { icon: typeof Search; title: string; hint: string; text: string }[] = [
  { icon: Search, title: "Trouver des entreprises", hint: "Prospection par secteur et ville", text: "Trouve 20 restaurants à " },
  { icon: FileSearch, title: "Analyser des sites", hint: "Audit des nouveaux prospects", text: "Analyse les nouveaux prospects" },
  { icon: Globe, title: "Créer un site", hint: "Démonstration pour un prospect", text: "Crée un site Internet pour " },
  { icon: Mail, title: "Préparer des messages", hint: "WhatsApp (Afrique) ou e-mail", text: "Prépare les messages WhatsApp des 10 meilleurs prospects" },
  { icon: LayoutList, title: "Mes prospects", hint: "Voir, filtrer, organiser", text: "Combien de prospects j'ai ?" },
  { icon: BarChart3, title: "Voir mes ventes", hint: "Suivi des opportunités", text: "Affiche mes ventes du mois" },
];

const now = () => new Date().toISOString();

export function Chat({ initialContextBusinessId, trailing }: { initialContextBusinessId: string | null; trailing?: React.ReactNode }) {
  const { zone, country } = useSelection();
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();
  const [busyText, setBusyText] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const histRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const list = loadConversations();
    setConvs(list);
    setActiveId(list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id ?? null);
    setLoaded(true);
  }, []);
  useEffect(() => { if (loaded) saveConversations(convs); }, [convs, loaded]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [activeId, convs, pending]);
  useEffect(() => {
    const d = histRef.current;
    if (!d) return;
    if (historyOpen && !d.open) d.showModal();
    if (!historyOpen && d.open) d.close();
  }, [historyOpen]);

  const active = useMemo(() => convs.find((c) => c.id === activeId) ?? null, [convs, activeId]);
  /** « ce prospect » : le prospect cité par la dernière réponse qui n'en concerne qu'un seul, sinon celui de l'adresse. */
  const contextBusinessId = useMemo(() => {
    for (const m of [...(active?.messages ?? [])].reverse()) for (const s of [...(m.reply?.steps ?? [])].reverse()) if (s.businessIds.length === 1) return s.businessIds[0]!;
    return initialContextBusinessId;
  }, [active, initialContextBusinessId]);

  const patch = useCallback((id: string, fn: (c: Conversation) => Conversation) => setConvs((list) => list.map((c) => (c.id === id ? fn(c) : c))), []);

  const send = useCallback((raw: string, opts: { requestId?: string; confirmed?: boolean; convId?: string; skipUserMessage?: boolean } = {}) => {
    const t = raw.trim();
    if (!t || pending) return;
    const requestId = opts.requestId ?? newId();
    let convId = opts.convId ?? activeId;
    if (!convId) {
      convId = newId();
      const c: Conversation = { id: convId, title: titleOf(t), createdAt: now(), updatedAt: now(), messages: [] };
      setConvs((l) => [c, ...l]);
      setActiveId(convId);
    }
    const cid = convId;
    if (!opts.skipUserMessage) patch(cid, (c) => ({ ...c, title: c.messages.length === 0 ? titleOf(t) : c.title, updatedAt: now(), messages: [...c.messages, { id: newId(), role: "user", text: t, at: now() }] }));
    setText("");
    setBusyText(t);
    startTransition(async () => {
      const reply = await askAssistant({ requestId, text: t, zone, countryCode: country?.code ?? null, contextBusinessId, confirmed: opts.confirmed === true });
      const msg: ChatMessage = { id: newId(), role: "assistant", text: reply.text, at: reply.at, reply, ...(reply.confirmation ? { pendingRequest: { requestId, text: t } } : {}) };
      patch(cid, (c) => ({ ...c, updatedAt: now(), messages: [...c.messages.map((m) => (opts.confirmed && m.pendingRequest?.requestId === requestId ? { ...m, pendingRequest: undefined } : m)), msg] }));
      setBusyText(null);
    });
  }, [activeId, contextBusinessId, country, patch, pending, zone]);

  const newConversation = () => { setActiveId(null); setText(""); setHistoryOpen(false); inputRef.current?.focus(); };
  const removeConversation = (id: string) => { setConvs((l) => l.filter((c) => c.id !== id)); if (activeId === id) setActiveId(null); };
  const fill = (t: string) => { setText(t); requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(t.length, t.length); }); };

  const messages = active?.messages ?? [];
  const welcome = loaded && messages.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* En-tête de la conversation */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--surface)] px-3 py-2 sm:px-5">
        <div className="min-w-0">
          <h1 className="truncate text-base font-bold sm:text-lg">{active ? active.title : "Assistant WebAI"}</h1>
          <p className="hidden truncate text-xs text-[var(--muted)] sm:block">Discutez avec WebAI, donnez des instructions et pilotez les agents.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {trailing}
          <button type="button" onClick={() => setHistoryOpen(true)} className="btn btn-sm" aria-label="Historique des conversations"><History size={16} aria-hidden /><span className="max-sm:sr-only">Historique</span></button>
          <button type="button" onClick={newConversation} className="btn btn-sm btn-primary" aria-label="Nouvelle conversation"><Plus size={16} aria-hidden /><span className="max-sm:sr-only">Nouvelle</span></button>
        </div>
      </div>

      {/* Fil de la conversation */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6" aria-live="polite" aria-busy={pending}>
        {welcome && (
          <div className="mx-auto grid max-w-3xl gap-6 pt-2 sm:pt-8">
            <div className="grid justify-items-center gap-2 text-center">
              <BrandMark size={56} />
              <h2 className="text-2xl font-bold sm:text-3xl">Bonjour</h2>
              <p className="max-w-md text-sm text-[var(--muted)] sm:text-base">Je suis WebAI, votre assistant. Dites-moi ce que vous voulez faire : je lance les vraies tâches de WebAI et je vous rends compte du résultat.</p>
            </div>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {QUICK.map((q) => {
                const Icon = q.icon;
                return (
                  <li key={q.title}>
                    <button type="button" onClick={() => fill(q.text)} className="card flex min-h-16 w-full items-center gap-3 p-3 text-left transition-shadow hover:shadow-[var(--shadow-md)]">
                      <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--primary-soft)] text-[var(--primary-text)]"><Icon size={20} aria-hidden /></span>
                      <span className="min-w-0"><span className="block text-sm font-semibold">{q.title}</span><span className="block text-xs text-[var(--muted)]">{q.hint}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="text-center text-xs text-[var(--muted)]">Exemple : « Trouve 30 hôtels à Dakar ». Les demandes simples sont comprises par des règles, sans modèle de langage (un modèle gratuit peut les compléter si l&apos;agence l&apos;active dans Configuration). Je lance uniquement ce que je comprends, et je vous le dis quand je ne comprends pas.</p>
            <p className="text-center text-xs"><Link href="/prospector#import" className="underline">Importer une liste d&apos;entreprises réelles (CSV)</Link></p>
          </div>
        )}

        <ol className="mx-auto grid max-w-3xl gap-4">
          {messages.map((m) => (
            <li key={m.id} className={m.role === "user" ? "flex justify-end" : "flex gap-2.5"}>
              {m.role === "assistant" && <span className="mt-0.5 shrink-0"><BrandMark size={28} /></span>}
              <div className={m.role === "user" ? "max-w-[85%] rounded-[var(--radius-lg)] rounded-br-sm bg-[var(--primary)] px-3.5 py-2 text-sm text-[var(--on-primary)]" : "min-w-0 flex-1"}>
                {m.role === "user" ? <p className="whitespace-pre-wrap break-words">{m.text}</p> : m.reply ? (
                  <>
                    <ReplyView reply={m.reply} />
                    {m.reply.confirmation && m.pendingRequest && (
                      <div role="alertdialog" aria-label="Confirmation requise" className="mt-3 grid gap-3 rounded-[var(--radius-lg)] border border-[var(--warning)]/50 bg-[var(--warning-soft)] p-3 text-sm">
                        <p className="font-semibold text-[var(--warning-text)]">Confirmation requise</p>
                        <ul className="grid list-disc gap-1 pl-5">{m.reply.confirmation.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                        <p className="text-xs text-[var(--muted)]">Étapes : {m.reply.confirmation.stepTitles.join(" → ")}</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={pending} onClick={() => send(m.pendingRequest!.text, { requestId: m.pendingRequest!.requestId, confirmed: true, skipUserMessage: true })} className="btn btn-primary">Confirmer et exécuter</button>
                          <button type="button" disabled={pending} onClick={() => patch(active!.id, (c) => ({ ...c, messages: c.messages.map((x) => (x.id === m.id ? { ...x, pendingRequest: undefined, text: "Demande annulée : rien n'a été exécuté." , reply: { ...x.reply!, text: "Demande annulée : rien n'a été exécuté.", confirmation: undefined } } : x)) }))} className="btn">Annuler</button>
                        </div>
                      </div>
                    )}
                  </>
                ) : <p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>}
              </div>
            </li>
          ))}
          {pending && (
            <li className="flex gap-2.5" role="status">
              <span className="mt-0.5 shrink-0"><BrandMark size={28} /></span>
              <div className="grid gap-1 text-sm">
                <p className="flex items-center gap-2 font-medium"><LoaderCircle size={16} aria-hidden className="animate-spin" />WebAI traite votre demande…</p>
                {busyText && <p className="text-xs text-[var(--muted)]">« {busyText.length > 80 ? `${busyText.slice(0, 79)}…` : busyText} »</p>}
                <p className="text-xs text-[var(--muted)]">Les opérations réelles (recherche, analyse) peuvent durer plusieurs minutes. Gardez cette page ouverte : une demande n&apos;est jamais exécutée deux fois.</p>
              </div>
            </li>
          )}
        </ol>
        <div ref={endRef} />
      </div>

      {/* Zone de saisie : reste accessible en bas de l'espace de travail */}
      <form
        onSubmit={(e) => { e.preventDefault(); send(text); }}
        className="shrink-0 border-t border-[var(--line)] bg-[var(--surface)] p-2.5 sm:p-4"
      >
        <label htmlFor="assistant-input" className="sr-only">Votre instruction</label>
        <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-[var(--radius-lg)] border border-[var(--line-strong)] bg-[var(--surface)] p-1.5 focus-within:border-[var(--primary)] focus-within:shadow-[var(--ring)]">
          <textarea
            id="assistant-input"
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }}
            rows={1}
            maxLength={1000}
            placeholder="Décrivez votre demande…"
            className="max-h-40 min-h-11 flex-1 resize-none bg-transparent px-2.5 py-2.5 text-base outline-none sm:text-sm"
            disabled={pending}
          />
          <button type="submit" disabled={pending || text.trim() === ""} aria-label="Envoyer" className="btn btn-primary size-11 shrink-0 !p-0">
            {pending ? <LoaderCircle size={18} aria-hidden className="animate-spin" /> : <SendHorizontal size={18} aria-hidden />}
          </button>
        </div>
      </form>

      {/* Historique des conversations (dialogue natif) */}
      <dialog
        ref={histRef}
        onClose={() => setHistoryOpen(false)}
        onClick={(e) => { if (e.target === histRef.current) setHistoryOpen(false); }}
        aria-label="Historique des conversations"
        className="m-auto max-h-[80dvh] w-[min(30rem,calc(100vw-2rem))] rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)] p-0 text-[var(--fg)] shadow-[var(--shadow-md)] backdrop:bg-black/40"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] p-4">
          <h2 className="text-base font-semibold">Historique</h2>
          <button type="button" onClick={() => setHistoryOpen(false)} aria-label="Fermer" className="inline-flex size-10 items-center justify-center rounded-full hover:bg-[var(--surface-2)]"><X size={18} aria-hidden /></button>
        </div>
        <div className="max-h-[60dvh] overflow-y-auto p-2">
          {convs.length === 0 ? <p className="p-4 text-sm text-[var(--muted)]">Aucune conversation pour l&apos;instant.</p> : (
            <ul className="grid gap-1">
              {[...convs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((c) => (
                <li key={c.id} className={`flex items-center gap-2 rounded-[var(--radius-md)] p-1 ${c.id === activeId ? "bg-[var(--primary-soft)]" : ""}`}>
                  <button type="button" onClick={() => { setActiveId(c.id); setHistoryOpen(false); }} className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-sm)] px-2 text-left">
                    <span className="block truncate text-sm font-medium">{c.title}</span>
                    <span className="block text-xs text-[var(--muted)]">{new Date(c.updatedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} · {c.messages.length} message(s)</span>
                  </button>
                  <ConfirmDialog triggerLabel="Supprimer" title="Supprimer cette conversation ?" description="Elle sera effacée de cet appareil. Les opérations déjà exécutées (recherches, analyses, brouillons) ne sont pas annulées et restent dans leurs modules." triggerClassName="btn btn-sm btn-danger" tone="danger">
                    <button type="button" onClick={() => removeConversation(c.id)} className="btn btn-danger btn-block"><Trash2 size={16} aria-hidden />Supprimer définitivement</button>
                  </ConfirmDialog>
                </li>
              ))}
            </ul>
          )}
        </div>
      </dialog>
    </div>
  );
}
