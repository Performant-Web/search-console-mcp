// What `wrangler types` cannot know from wrangler.jsonc.

interface ExtraEnv {
	// The data repo App's private key (.pem). A secret, and only needed when
	// DATA_REPO is set, so it is not in the config's required list.
	DATA_APP_PRIVATE_KEY: string;
	// Put there by the OAuth library for the sign-in pages.
	OAUTH_PROVIDER: import( '@cloudflare/workers-oauth-provider' ).OAuthHelpers;
}

interface Env extends ExtraEnv {}

declare namespace Cloudflare {
	interface Env extends ExtraEnv {}
}
