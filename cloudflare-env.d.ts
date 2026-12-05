declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    ASSETS?: Fetcher;
    LOCAL_DEVELOPMENT?: string;
    APP_ORIGIN?: string;
    FLEX_ENCRYPTION_KEY?: string;
  }
}
