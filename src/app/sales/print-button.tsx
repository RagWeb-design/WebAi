"use client";

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="rounded-md border px-3 py-1.5 text-sm font-medium print:hidden" style={{ borderColor: "var(--line)" }}>
      Imprimer
    </button>
  );
}
