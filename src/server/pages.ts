// The two small HTML pages of the sign-in. Everything that came from the
// client (its name, its domain, the redirect host) is escaped: with dynamic
// registration, an attacker chooses those strings.

import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';

export const escapeHtml = ( value: string ): string => value.replace( /[&<>"']/g, ( char ) => `&#${ char.charCodeAt( 0 ) };` );

const shell = ( title: string, body: string ): string => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${ escapeHtml( title ) }</title>
<style>
	body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; background: #fff; }
	h1 { font-size: 1.4rem; }
	button { font: inherit; padding: .5rem 1.1rem; margin-right: .5rem; border-radius: .4rem; border: 1px solid #1a1a1a; background: #fff; color: #1a1a1a; cursor: pointer; }
	button.primary { background: #1a1a1a; color: #fff; }
	.warn { border-left: 4px solid #b45309; padding-left: .75rem; }
	@media (prefers-color-scheme: dark) { body { color: #eee; background: #111; } button { border-color: #eee; background: #111; color: #eee; } button.primary { background: #eee; color: #111; } }
</style>
${ body }
</html>`;

export function consentPage( details: ConsentDescription, handle: string ): string {
	const name = escapeHtml( details.clientName || 'An app' );
	const origin = details.clientDomain
		? `Published by <strong>${ escapeHtml( details.clientDomain ) }</strong>.`
		: 'This app registered itself, so its name is not verified.';
	return shell( `Allow ${ details.clientName || 'this app' }?`, `<h1>Allow ${ name } to use this sitesignals server?</h1>
<p>${ origin } Access will be sent to <strong>${ escapeHtml( details.redirectHost ) }</strong>.</p>
${ details.redirectIsLoopback ? '<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started signing in from it.</p>' : '' }
<p>It will be able to read every Search Console property this server's Google service account has been added to: search numbers, index status and sitemaps. Submitting a sitemap asks for confirmation each time.</p>
<p>Next you sign in with GitHub. Only this server's one allowed account gets in.</p>
<form method="post">
	<input type="hidden" name="handle" value="${ escapeHtml( handle ) }">
	<p><button class="primary" name="decision" value="approve">Continue with GitHub</button> <button name="decision" value="deny">Cancel</button></p>
</form>` );
}

export function messagePage( title: string, message: string ): string {
	return shell( title, `<h1>${ escapeHtml( title ) }</h1>\n<p>${ escapeHtml( message ) }</p>` );
}
