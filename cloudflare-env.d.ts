declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    ASSETS?: Fetcher;
    LOCAL_DEVELOPMENT?: string;
    APP_ORIGIN?: string;
    FLEX_ENCRYPTION_KEY?: string;
    OPTION_CASH_EQUIVALENTS?: string;
    ACCESS_LOCAL_SETUP?: string;
    ACCESS_PROVISIONING?: string;
    DAILY_ACCOUNT_SYNC?: string;
    DAILY_SYNC_SERVICE_TOKEN_HASH?: string;
    DAILY_SYNC_ORIGIN?: string;
    MARKET_SERVICE_TOKEN_HASH?: string;
    SEED_SERVICE_TOKEN_HASH?: string;
    COLLECTOR_HOST_CREDENTIALS?: string;
    FOMO_STOCK_QUOTE_MCP?: string;
    FOMO_FUTU_CN_USAGE?: string;
    FOMO_TENCENT_EXPERIMENT?: string;
  }
}
