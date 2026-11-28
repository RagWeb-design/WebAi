/**
 * Interface SQL minimale. Deux implémentations :
 *  - PGlite (Postgres en WASM) pour le développement local et les tests, sans réseau ;
 *  - `pg` vers le projet Supabase DÉDIÉ à l'agence, une fois créé et approuvé.
 * Le reste du code ne dépend que de cette interface.
 */
export interface QueryResult<T> {
  rows: T[];
}

export interface SqlClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Exécute un script multi-instructions, sans paramètres. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}
