// The sign-in, for the Workers entry: the consent page, the GitHub sign-in
// and a plain front page. Everything else under OAuth (tokens, registration,
// discovery) is answered by Cloudflare's library, which is why this file is
// Workers-specific.
//
// The client signs in to this Worker (the Worker is its own authorization
// server); the person's identity comes from GitHub, and exactly one GitHub
// login is let in. The GitHub token is used once to read the login and is
// not kept.
//
// The sign-in can change browsers on the way: it starts in the client's own
// window, and GitHub's answer can open in the person's default browser,
// which never got this Worker's cookie. The `state` GitHub returns is still
// checked against KV (ten minutes, once), and that browser is asked to
// confirm before anything is granted. See `callback` below.

import { AuthorizationError, CimdFetchError, authorizationErrorRedirect, type AuthRequest, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { Hono } from 'hono';
import { loadModules, type Config } from '../core/index.js';
import { consentPage, finishPage, messagePage, type Asked } from './pages.js';

export interface AuthEnv {
	OAUTH_PROVIDER: OAuthHelpers;
	OAUTH_KV: KVNamespace;
	ALLOWED_GITHUB_LOGIN: string;
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
	GOOGLE_SERVICE_ACCOUNT_KEY: string;
	MODULES?: string;
	ALLOW_WRITES?: string;
}

// The deployment's settings, as the core takes them.
export const settings = ( env: Pick<AuthEnv, 'GOOGLE_SERVICE_ACCOUNT_KEY' | 'MODULES' | 'ALLOW_WRITES'> ): Config => (
	{ serviceAccountKey: env.GOOGLE_SERVICE_ACCOUNT_KEY, modules: env.MODULES, allowWrites: env.ALLOW_WRITES }
);

// A setting that cannot work (the key, the modules). Shown on the sign-in
// page, so the person setting a deployment up reads it there and not as a
// failed call after signing in. It names the setting, never its value.
class SetupError extends Error {}

function checkSetup( env: AuthEnv ): void {
	try {
		loadModules( settings( env ) );
	} catch ( error ) {
		throw new SetupError( ( error as Error ).message );
	}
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
	checkSetup( env );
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
	const { state, headers: bound } = await oauth.beginUpstream( approved.request );
	const headers = approved.headers;
	const [ binding = '' ] = bound.getSetCookie();
	headers.append( 'Set-Cookie', binding );
	// For the callback in another browser: the cookie this one just got, and
	// what was approved, to show there. Only someone holding the state can
	// find it, and the approved request itself stays in the library's record.
	const details = await oauth.describeConsent( approved.request );
	const hop: Hop = {
		cookie: binding.split( ';' )[ 0 ]!,
		asked: { clientName: details.clientName, clientDomain: details.clientDomain, redirectHost: details.redirectHost, redirectIsLoopback: details.redirectIsLoopback },
	};
	await env.OAUTH_KV.put( await hopKey( state ), JSON.stringify( hop ), { expirationTtl: HOP_SECONDS } );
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

// What the approving browser left for a callback that arrives in another one.
interface Hop {
	// The library's binding cookie for this state, as `name=value`.
	cookie: string;
	asked: Asked;
}

// As long as the library keeps the state itself.
const HOP_SECONDS = 600;

async function hopKey( state: string ): Promise<string> {
	const hash = new Uint8Array( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( state ) ) );
	return `hop:${ [ ...hash ].map( ( b ) => b.toString( 16 ).padStart( 2, '0' ) ).join( '' ) }`;
}

const hasCookie = ( request: Request, name: string ): boolean => ( request.headers.get( 'Cookie' ) ?? '' ).split( ';' ).some( ( part ) => part.split( '=' )[ 0 ]!.trim() === name );

// GitHub sends the person here: GET, with its code and the state from
// /authorize. The library takes a state once, within ten minutes, and only
// from the browser holding the cookie set when the state was made.
//
//   Same browser:    straight through, as before.
//   Another browser: the state is still looked up in KV. A page there says
//                    what was approved and asks to finish; its button posts
//                    back here, and only then is the cookie's value, kept in
//                    KV beside the state, given to the library in the
//                    browser's place.
//
// The page is what keeps a state made by someone else from being finished
// by a person who only followed a link: without it, their GitHub session
// would complete a sign-in they never saw.
async function callback( request: Request, env: AuthEnv ): Promise<Response> {
	const oauth = env.OAUTH_PROVIDER;
	const url = new URL( request.url );
	const posted = request.method === 'POST' ? await request.formData() : null;
	const param = ( name: string ): string => ( posted ? String( posted.get( name ) ?? '' ) : url.searchParams.get( name ) ?? '' );
	const state = param( 'state' );
	const code = param( 'code' );
	const declined = ! code || Boolean( url.searchParams.get( 'error' ) );

	const key = await hopKey( state );
	const hop = state ? await env.OAUTH_KV.get<Hop>( key, 'json' ) : null;
	if ( posted && ! hop ) {
		throw new AuthorizationError( 'invalid_request', { description: 'This sign-in expired or was already used' } );
	}
	const elsewhere = hop !== null && ! hasCookie( request, hop.cookie.split( '=' )[ 0 ]! );
	if ( elsewhere && ! posted && ! declined ) {
		return html( finishPage( hop.asked, state, code ) );
	}
	// Confirmed there, or GitHub said no (which grants nothing): the cookie
	// comes from KV. With no record at all the library decides, and refuses.
	const resumed = hop && ( elsewhere || posted )
		? new Request( `${ url.origin }/callback?${ new URLSearchParams( { state } ) }`, { headers: { Cookie: hop.cookie } } )
		: request;
	const { request: original, headers } = await oauth.finishUpstream( resumed );
	if ( hop ) {
		await env.OAUTH_KV.delete( key );
	}
	if ( declined ) {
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
	console.log( JSON.stringify( { event: 'signin', login: user.login, client: original.clientId, ...( posted ? { finished: 'in another browser' } : {} ), at: new Date().toISOString() } ) );
	return redirect( redirectTo, headers );
}

export const signIn = new Hono<{ Bindings: AuthEnv }>();

signIn.get( '/authorize', ( c ) => authorizePage( c.req.raw, c.env ) );
signIn.post( '/authorize', ( c ) => authorizeDecision( c.req.raw, c.env ) );
signIn.on( [ 'GET', 'POST' ], '/callback', ( c ) => callback( c.req.raw, c.env ) );
signIn.get( '/', ( c ) => html( messagePage( 'sitesignals', `This is a private MCP server. Add ${ new URL( c.req.url ).origin }/mcp to your client as a remote MCP server to use it.` ) ) );
signIn.notFound( () => new Response( 'Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } } ) );

signIn.onError( ( error ) => {
	if ( error instanceof AuthorizationError && error.redirectTo ) {
		return redirect( error.redirectTo );
	}
	if ( error instanceof AuthorizationError ) {
		// The library ends some of its reasons with "; start again".
		const why = ( error.description ?? 'The request was not valid' ).replace( /[;,.]?\s*start again\.?$/i, '' ).replace( /\.$/, '' );
		return html( messagePage( 'Sign-in could not continue', `${ why }. Start again from your client.` ), 400 );
	}
	if ( error instanceof SetupError ) {
		console.log( JSON.stringify( { event: 'error', where: 'settings', error: error.message, at: new Date().toISOString() } ) );
		return html( messagePage( 'This server is not set up yet', `${ error.message.replace( /\.$/, '' ) }. Fix the setting, deploy, and start again from your client.` ), 500 );
	}
	if ( error instanceof CimdFetchError ) {
		return html( messagePage( 'Sign-in could not continue', 'This app could not be verified.' ), 400 );
	}
	console.log( JSON.stringify( { event: 'error', error: error.message, at: new Date().toISOString() } ) );
	return html( messagePage( 'Sign-in could not continue', 'Something went wrong on this server. Its log has the reason.' ), 500 );
} );
