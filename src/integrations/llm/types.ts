/** Fournisseur de modèle de langage. Interface neutre : Groq, ou tout service compatible « chat/completions » avec appels d'outils. */
export interface LlmTool { name: string; description: string; parameters: Record<string, unknown> }
export interface LlmRequest { system: string; user: string; tool: LlmTool; maxOutputTokens: number; timeoutMs: number }
export interface LlmResult {
  /** Arguments JSON de l'appel d'outil (texte brut, à valider par l'appelant). */
  toolArguments: string | null;
  /** Texte libre éventuel (repli si le modèle n'a pas appelé l'outil). */
  text: string | null;
  totalTokens: number;
}
export interface LlmProvider {
  readonly name: string;
  complete(req: LlmRequest): Promise<LlmResult>;
}
