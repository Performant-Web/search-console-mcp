// The sign-in, for the Workers entry: the consent page, the GitHub sign-in
// and a plain front page. Everything else under OAuth (tokens, registration,
// discovery) is answered by Cloudflare's library, which is why this file is
// Workers-specific.
//
// The client signs in to this Worker (the Worker is its own authorization
// server); the person's identity comes from GitHub, and exactly one GitHub
// login is let in. The GitHub token is used once to read the login and is
// not kept.

import { AuthorizationError, CimdFetchError, authorizationErrorRedirect, type AuthRequest, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { Hono } from 'hono';
import { consentPage, messagePage } from './pages.js';

export interface AuthEnv {
	OAUTH_PROVIDER: OAuthHelpers;
	ALLOWED_GITHUB_LOGIN: string;
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
}

export interface Props {
	login: string;
}

// Where a client may send the person back: Claude on the web, or an app on
// this computer (Claude Code listens on a loopback port).
export function redirectAllowed( uri: string ): boolean {
	let url: URL;
	try {
		url = new URL( uri );
	} catch {
		return false;
	}
	if ( url.protocol === 'https:' ) {
		return ( url.hostname === 'claude.ai' || url.hostname === 'claude.com' ) && url.pathname === '/api/mcp/auth_callback';
	}
	return url.protocol === 'http:' && ( url.hostname === 'localhost' || url.hostname === '127.0.0.1' );
}

const html = ( body: string, status = 200, headers = new Headers() ): Response => {
	headers.set( 'Content-Type', 'text/html; charset=utf-8' );
	headers.set( 'Cache-Control', 'no-store' );
	headers.set( 'X-Frame-Options', 'DENY' );
	// No form-action: browsers apply it to the whole redirect chain after the
	// form (GitHub, then back to the client), and would block the sign-in.
	headers.set( 'Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" );
	headers.set( 'Referrer-Policy', 'no-referrer' );
	headers.set( 'X-Content-Type-Options', 'nosniff' );
	return new Response( body, { status, headers } );
};

const redirect = ( location: string, headers = new Headers() ): Response => {
	headers.set( 'Location', location );
	headers.set( 'Cache-Control', 'no-store' );
	return new Response( null, { status: 302, headers } );
};

function checkRedirect( request: AuthRequest ): void {
	if ( ! redirectAllowed( request.redirectUri ) ) {
		// No redirectUri on the error: it is rendered here, never sent there.
		throw new AuthorizationError( 'invalid_request', { description: 'This deployment only signs in Claude (claude.ai) and apps on this computer.' } );
	}
}

async function authorizePage( request: Request, env: AuthEnv ): Promise<Response> {
	const oauth = env.OAUTH_PROVIDER;
	const parsed = await oauth.parseAuthRequest( request );
	checkRedirect( parsed );
	const details = await oauth.describeConsent( parsed );
	const consent = await oauth.beginConsent( parsed );
	return html( consentPage( details, consent.handle ), 200, consent.headers );
}

async function authorizeDecision( request: Request, env: AuthEnv ): Promise<Response> {
	const oauth = env.OAUTH_PROVIDER;
	const form = await request.formData();
	const handle = String( form.get( 'handle' ) ?? '' );
	if ( form.get( 'decision' ) !== 'approve' ) {
		const denied = await oauth.denyConsent( request, handle );
		return new Response( null, { status: 302, headers: denied.headers } );
	}
	const approved = await oauth.approveConsent( request, handle );
	checkRedirect( approved.request );
	const { state, headers } = await oauth.beginUpstream( approved.request, { headers: approved.headers } );
	const github = new URL( 'https://github.com/login/oauth/authorize' );
	github.searchParams.set( 'client_id', env.GITHUB_CLIENT_ID );
	github.searchParams.set( 'redirect_uri', `${ new URL( request.url ).origin }/callback` );
	github.searchParams.set( 'state', state );
	github.searchParams.set( 'allow_signup', 'false' );
	// No scope: the login name is public, and nothing else is needed.
	return redirect( github.toString(), headers );
}

async function githubLogin( code: string, origin: string, env: AuthEnv ): Promise<{ id: number; login: string }> {
	const tokenRes = await fetch( 'https://github.com/login/oauth/access_token', {
		method: 'POST',
		headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'sitesignals' },
		body: JSON.stringify( { client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: `${ origin }/callback` } ),
	} );
	const token = await tokenRes.json() as { access_token?: string; error?: string; error_description?: string };
	if ( ! tokenRes.ok || ! token.access_token ) {
		throw new Error( `GitHub did not accept the sign-in: ${ token.error_description || token.error || tokenRes.status }` );
	}
	const userRes = await fetch( 'https://api.github.com/user', {
		headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${ token.access_token }`, 'User-Agent': 'sitesignals' },
	} );
	if ( ! userRes.ok ) {
		throw new Error( `GitHub did not say who signed in (${ userRes.status })` );
	}
	const user = await userRes.json() as { id: number; login: string };
	return { id: user.id, login: user.login };
}

async function callback( request: Request, env: AuthEnv ): Promise<Response> {
	const oauth = env.OAUTH_PROVIDER;
	const url = new URL( request.url );
	const { request: original, headers } = await oauth.finishUpstream( request );
	const code = url.searchParams.get( 'code' );
	if ( url.searchParams.get( 'error' ) || ! code ) {
		return redirect( authorizationErrorRedirect( original, 'access_denied' ), headers );
	}
	const user = await githubLogin( code, url.origin, env );
	if ( ! env.ALLOWED_GITHUB_LOGIN || user.login.toLowerCase() !== env.ALLOWED_GITHUB_LOGIN.trim().toLowerCase() ) {
		// The refused login is logged and nothing about it is stored.
		console.log( JSON.stringify( { event: 'signin_refused', login: user.login, at: new Date().toISOString() } ) );
		return redirect( authorizationErrorRedirect( original, 'access_denied', 'This GitHub account is not allowed to use this deployment.' ), headers );
	}
	const props: Props = { login: user.login };
	const { redirectTo } = await oauth.completeAuthorization( {
		request: original,
		userId: String( user.id ),
		metadata: { login: user.login },
		scope: original.scope,
		props,
	} );
	console.log( JSON.stringify( { event: 'signin', login: user.login, client: original.clientId, at: new Date().toISOString() } ) );
	return redirect( redirectTo, headers );
}

export const signIn = new Hono<{ Bindings: AuthEnv }>();

signIn.get( '/authorize', ( c ) => authorizePage( c.req.raw, c.env ) );
signIn.post( '/authorize', ( c ) => authorizeDecision( c.req.raw, c.env ) );
signIn.get( '/callback', ( c ) => callback( c.req.raw, c.env ) );
signIn.get( '/', ( c ) => html( messagePage( 'sitesignals', `This is a private MCP server. Add ${ new URL( c.req.url ).origin }/mcp to your client as a remote MCP server to use it.` ) ) );
signIn.notFound( () => new Response( 'Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } } ) );

signIn.onError( ( error ) => {
	if ( error instanceof AuthorizationError && error.redirectTo ) {
		return redirect( error.redirectTo );
	}
	if ( error instanceof AuthorizationError ) {
		return html( messagePage( 'Sign-in could not continue', `${ error.description } Start again from your client.` ), 400 );
	}
	if ( error instanceof CimdFetchError ) {
		return html( messagePage( 'Sign-in could not continue', 'This app could not be verified.' ), 400 );
	}
	console.log( JSON.stringify( { event: 'error', error: error.message, at: new Date().toISOString() } ) );
	return html( messagePage( 'Sign-in could not continue', 'Something went wrong on this server. Its log has the reason.' ), 500 );
} );
