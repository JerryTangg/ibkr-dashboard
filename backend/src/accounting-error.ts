export class AccountingError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
