// Types for check-migrations.mjs, so TypeScript tests can import it.

export type UnmarkedContract = { line: number; problem: string }

export declare function findUnmarkedContracts(sql: string): UnmarkedContract[]
