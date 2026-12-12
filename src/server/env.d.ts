// What `wrangler types` cannot know from wrangler.jsonc.

interface ExtraEnv {
	// Put there by the OAuth library for the sign-in pages.
	OAUTH_PROVIDER: import( '@cloudflare/workers-oauth-provider' ).OAuthHelpers;
}

interface Env extends ExtraEnv {}

declare namespace Cloudflare {
	interface Env extends ExtraEnv {}
}
