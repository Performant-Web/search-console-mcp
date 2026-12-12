// The Worker end to end, in workerd: registration, consent, the GitHub
// sign-in, tokens, the MCP endpoint, and the cron. GitHub and Google are
// answered by the test.

import { createExecutionContext, createScheduledController, reset, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { redirectAllowed } from '../src/auth/handler';
import { forgetToken } from '../src/google';
import { fakeFetch, googleToken, json, serviceAccountKey, testKeys, type FakeFetch } from './helpers';

const ORIGIN = 'https://sc.example.com';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

let net: FakeFetch;
let testEnv: Env;
const logs: Record<string, unknown>[] = [];

// Who GitHub says signed in.
let githubUser = { id: 583231, login: 'octocat' };

beforeEach( async () => {
	// Empty KV: no test sees another's clients, grants or backfill flag.
	await reset();
	forgetToken();
	logs.length = 0;
	githubUser = { id: 583231, login: 'octocat' };
	net = fakeFetch( [
		[ 'github.com/login/oauth/access_token', json( { access_token: 'gho_once', token_type: 'bearer' } ) ],
		[ 'api.github.com/user', () => json( githubUser ) ],
		[ 'oauth2.googleapis.com/token', googleToken() ],
		[ 'searchAnalytics/query', json( { rows: [ { keys: [ 'wp cron' ], clicks: 1, impressions: 9, ctr: 0.11, position: 4 } ] } ) ],
	] );
	vi.spyOn( globalThis, 'fetch' ).mockImplementation( net.fetch );
	vi.spyOn( console, 'log' ).mockImplementation( ( line: unknown ) => {
		try {
			logs.push( JSON.parse( String( line ) ) as Record<string, unknown> );
		} catch {
			// Not one of ours.
		}
	} );
	testEnv = { ...env, GOOGLE_SA_KEY: await serviceAccountKey() };
} );

afterEach( () => {
	vi.restoreAllMocks();
	vi.useRealTimers();
} );

async function send( request: Request, e: Env = testEnv ): Promise<Response> {
	const ctx = createExecutionContext();
	const res = await worker.fetch( request, e, ctx );
	await waitOnExecutionContext( ctx );
	return res;
}

const cookies = ( res: Response ): string => res.headers.getSetCookie().map( ( c ) => c.split( ';' )[ 0 ] ).join( '; ' );

async function s256( verifier: string ): Promise<string> {
	const hash = new Uint8Array( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( verifier ) ) );
	return btoa( String.fromCharCode( ...hash ) ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/, '' );
}

async function register( redirectUri = CALLBACK, e: Env = testEnv ): Promise<Response> {
	return send( new Request( `${ ORIGIN }/oauth/register`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify( { client_name: 'Claude', redirect_uris: [ redirectUri ], token_endpoint_auth_method: 'none', grant_types: [ 'authorization_code', 'refresh_token' ], response_types: [ 'code' ] } ),
	} ), e );
}

// The whole sign-in. Returns the response that ends it: a redirect back to
// the client, with a code when the login was let in.
async function signIn( e: Env = testEnv ): Promise<{ clientId: string; verifier: string; back: URL; consentHtml: string }> {
	const { client_id: clientId } = await ( await register( CALLBACK, e ) ).json() as { client_id: string };
	const verifier = 'verifier-'.padEnd( 50, 'x' );
	const authorize = new URL( `${ ORIGIN }/authorize` );
	authorize.search = new URLSearchParams( {
		response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 'client-state',
		code_challenge: await s256( verifier ), code_challenge_method: 'S256', resource: `${ ORIGIN }/mcp`,
	} ).toString();

	const page = await send( new Request( authorize ), e );
	expect( page.status ).toBe( 200 );
	const consentHtml = await page.text();
	const handle = /name="handle" value="([^"]+)"/.exec( consentHtml )![ 1 ]!;

	const approved = await send( new Request( authorize, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies( page ) },
		body: new URLSearchParams( { handle, decision: 'approve' } ),
	} ), e );
	expect( approved.status ).toBe( 302 );
	const github = new URL( approved.headers.get( 'Location' )! );
	expect( `${ github.origin }${ github.pathname }` ).toBe( 'https://github.com/login/oauth/authorize' );
	expect( github.searchParams.get( 'redirect_uri' ) ).toBe( `${ ORIGIN }/callback` );
	expect( github.searchParams.get( 'client_id' ) ).toBe( 'test-client-id' );

	const done = await send( new Request( `${ ORIGIN }/callback?code=gh-code&state=${ encodeURIComponent( github.searchParams.get( 'state' )! ) }`, { headers: { Cookie: cookies( approved ) } } ), e );
	expect( done.status ).toBe( 302 );
	return { clientId, verifier, back: new URL( done.headers.get( 'Location' )! ), consentHtml };
}

async function tokens( e: Env = testEnv ): Promise<{ access_token: string; refresh_token: string; expires_in: number; clientId: string }> {
	const { clientId, verifier, back } = await signIn( e );
	const res = await send( new Request( `${ ORIGIN }/oauth/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams( { grant_type: 'authorization_code', code: back.searchParams.get( 'code' )!, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${ ORIGIN }/mcp` } ),
	} ), e );
	expect( res.status ).toBe( 200 );
	return { ...( await res.json() as { access_token: string; refresh_token: string; expires_in: number } ), clientId };
}

function mcp( method: string, params: unknown, token?: string, e: Env = testEnv ): Promise<Response> {
	return send( new Request( `${ ORIGIN }/mcp`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...( token ? { Authorization: `Bearer ${ token }` } : {} ) },
		body: JSON.stringify( { jsonrpc: '2.0', id: 1, method, params } ),
	} ), e );
}

describe( 'discovery', () => {
	it( 'publishes the metadata a client needs, for this origin', async () => {
		const resource = await ( await send( new Request( `${ ORIGIN }/.well-known/oauth-protected-resource/mcp` ) ) ).json() as Record<string, unknown>;
		expect( resource ).toMatchObject( { resource: `${ ORIGIN }/mcp`, authorization_servers: [ ORIGIN ] } );
		const server = await ( await send( new Request( `${ ORIGIN }/.well-known/oauth-authorization-server` ) ) ).json() as Record<string, unknown>;
		expect( server ).toMatchObject( {
			issuer: ORIGIN, authorization_endpoint: `${ ORIGIN }/authorize`, token_endpoint: `${ ORIGIN }/oauth/token`, registration_endpoint: `${ ORIGIN }/oauth/register`,
			code_challenge_methods_supported: [ 'S256' ],
		} );
	} );
} );

describe( 'the MCP endpoint', () => {
	it( 'refuses a call with no token and points at the metadata', async () => {
		const res = await mcp( 'tools/list', {} );
		expect( res.status ).toBe( 401 );
		expect( res.headers.get( 'WWW-Authenticate' ) ).toContain( `resource_metadata="${ ORIGIN }/.well-known/oauth-protected-resource/mcp"` );
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'refuses a made-up token', async () => {
		expect( ( await mcp( 'tools/list', {}, 'user:grant:secret' ) ).status ).toBe( 401 );
	} );

	it( 'signs in the allowed login and answers tools/list and tools/call', async () => {
		const { access_token: token, refresh_token: refresh, expires_in: expires } = await tokens();
		expect( refresh ).toBeTruthy();
		expect( expires ).toBeLessThanOrEqual( 3600 );

		const init = await ( await mcp( 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, token ) ).json() as { result: { serverInfo: { name: string }; capabilities: unknown } };
		expect( init.result.serverInfo.name ).toBe( 'search-console' );
		expect( init.result.capabilities ).toEqual( { tools: {} } );

		const list = await ( await mcp( 'tools/list', {}, token ) ).json() as { result: { tools: { name: string }[] } };
		expect( list.result.tools.map( ( t ) => t.name ) ).toEqual( [ 'search_analytics', 'inspect_url', 'sitemaps_list', 'sitemaps_get', 'sitemaps_submit', 'sitemaps_delete', 'site_info' ] );

		const call = await ( await mcp( 'tools/call', { name: 'search_analytics', arguments: { dimensions: [ 'query' ], startDate: '2026-11-13', endDate: '2026-12-10' } }, token ) ).json() as { result: { content: { text: string }[]; isError?: boolean } };
		expect( call.result.isError ).toBeUndefined();
		expect( JSON.parse( call.result.content[ 0 ]!.text ) ).toEqual( { rows: [ { keys: [ 'wp cron' ], clicks: 1, impressions: 9, ctr: 0.11, position: 4 } ] } );
		// The property in the request to Google is the deployment's.
		expect( net.to( 'searchAnalytics' )[ 0 ]!.url ).toContain( encodeURIComponent( testEnv.SITE_URL ) );

		const line = logs.find( ( l ) => l.event === 'tool' )!;
		expect( line ).toMatchObject( { tool: 'search_analytics', login: 'octocat', google: 200, ok: true, params: { dimensions: [ 'query' ] } } );
		expect( JSON.stringify( logs ) ).not.toContain( token );
		expect( JSON.stringify( logs ) ).not.toMatch( /gho_once|google-token/ );
	} );

	it( 'refuses a write without confirm through the endpoint too', async () => {
		const { access_token: token } = await tokens();
		const call = await ( await mcp( 'tools/call', { name: 'sitemaps_submit', arguments: { feedpath: 'https://example.com/sitemap.xml' } }, token ) ).json() as { result: { content: { text: string }[]; isError?: boolean } };
		expect( call.result.isError ).toBe( true );
		expect( call.result.content[ 0 ]!.text ).toMatch( /was not run/ );
		expect( net.to( 'googleapis.com' ) ).toHaveLength( 0 );
	} );

	it( 'refuses an expired token, and a refresh gets a new one', async () => {
		const { access_token: token, refresh_token: refresh, clientId } = await tokens();
		vi.useFakeTimers( { now: Date.now() + 2 * 3600_000, toFake: [ 'Date' ] } );
		expect( ( await mcp( 'tools/list', {}, token ) ).status ).toBe( 401 );
		const res = await send( new Request( `${ ORIGIN }/oauth/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams( { grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId } ),
		} ) );
		const fresh = await res.json() as { access_token: string };
		expect( ( await mcp( 'tools/list', {}, fresh.access_token ) ).status ).toBe( 200 );
	} );

	it( 'refuses a token issued by another deployment', async () => {
		// The other deployment has its own KV namespace.
		const other = { ...testEnv, OAUTH_KV: ( env as unknown as { OTHER_KV: KVNamespace } ).OTHER_KV };
		const { access_token: theirs } = await tokens( other );
		expect( ( await mcp( 'tools/list', {}, theirs, other ) ).status ).toBe( 200 );
		expect( ( await mcp( 'tools/list', {}, theirs ) ).status ).toBe( 401 );
	} );
} );

describe( 'sign-in', () => {
	it( 'shows who is asking and where access goes, escaped', async () => {
		const { consentHtml } = await signIn();
		expect( consentHtml ).toContain( 'Allow Claude to use Search Console for sc-domain:example.com?' );
		expect( consentHtml ).toContain( '<strong>claude.ai</strong>' );
	} );

	it( 'refuses any other GitHub login, logs it and stores nothing about it', async () => {
		githubUser = { id: 42, login: 'someone-else' };
		const { back } = await signIn();
		expect( `${ back.origin }${ back.pathname }` ).toBe( CALLBACK );
		expect( back.searchParams.get( 'error' ) ).toBe( 'access_denied' );
		expect( back.searchParams.get( 'code' ) ).toBeNull();
		expect( back.searchParams.get( 'state' ) ).toBe( 'client-state' );
		expect( logs.find( ( l ) => l.event === 'signin_refused' ) ).toMatchObject( { login: 'someone-else' } );
		const stored = await testEnv.OAUTH_KV.list();
		expect( stored.keys.filter( ( k ) => /^(grant|token):/.test( k.name ) ) ).toEqual( [] );
		expect( JSON.stringify( stored.keys ) ).not.toContain( 'someone-else' );
	} );

	it( 'matches the allowed login whatever its capitals', async () => {
		githubUser = { id: 583231, login: 'OctoCat' };
		expect( ( await signIn() ).back.searchParams.get( 'code' ) ).toBeTruthy();
	} );

	it( 'sends the person back with access_denied when they cancel', async () => {
		const { client_id: clientId } = await ( await register() ).json() as { client_id: string };
		const authorize = `${ ORIGIN }/authorize?${ new URLSearchParams( { response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 's', code_challenge: await s256( 'v'.repeat( 50 ) ), code_challenge_method: 'S256' } ) }`;
		const page = await send( new Request( authorize ) );
		const handle = /name="handle" value="([^"]+)"/.exec( await page.text() )![ 1 ]!;
		const denied = await send( new Request( authorize, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies( page ) }, body: new URLSearchParams( { handle, decision: 'deny' } ) } ) );
		expect( new URL( denied.headers.get( 'Location' )! ).searchParams.get( 'error' ) ).toBe( 'access_denied' );
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'refuses a consent form posted without the page\'s cookie', async () => {
		const { client_id: clientId } = await ( await register() ).json() as { client_id: string };
		const authorize = `${ ORIGIN }/authorize?${ new URLSearchParams( { response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 's', code_challenge: await s256( 'v'.repeat( 50 ) ), code_challenge_method: 'S256' } ) }`;
		const page = await send( new Request( authorize ) );
		const handle = /name="handle" value="([^"]+)"/.exec( await page.text() )![ 1 ]!;
		const forged = await send( new Request( authorize, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams( { handle, decision: 'approve' } ) } ) );
		expect( forged.status ).toBe( 400 );
		expect( forged.headers.get( 'Location' ) ).toBeNull();
	} );

	it( 'only registers Claude and apps on this computer', async () => {
		expect( ( await register( 'https://evil.example/callback' ) ).status ).toBe( 400 );
		expect( ( await register( 'http://localhost:53124/callback' ) ).status ).toBe( 201 );
		expect( redirectAllowed( 'https://claude.ai/api/mcp/auth_callback' ) ).toBe( true );
		expect( redirectAllowed( 'https://claude.com/api/mcp/auth_callback' ) ).toBe( true );
		expect( redirectAllowed( 'http://127.0.0.1:8123/cb' ) ).toBe( true );
		expect( redirectAllowed( 'https://claude.ai.evil.example/api/mcp/auth_callback' ) ).toBe( false );
		expect( redirectAllowed( 'https://claude.ai/other' ) ).toBe( false );
		expect( redirectAllowed( 'http://example.com/cb' ) ).toBe( false );
		expect( redirectAllowed( 'not a url' ) ).toBe( false );
	} );

	it( 'answers discovery and registration quickly', async () => {
		const started = Date.now();
		await send( new Request( `${ ORIGIN }/.well-known/oauth-authorization-server` ) );
		await register();
		expect( Date.now() - started ).toBeLessThan( 10_000 );
	} );
} );

describe( 'the cron', () => {
	const at = ( iso: string ) => createScheduledController( { scheduledTime: new Date( iso ), cron: '7 * * * *' } );

	it( 'does nothing while DATA_REPO is empty', async () => {
		await worker.scheduled( at( '2026-12-12T11:07:00Z' ), testEnv );
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'runs the daily pull at PULL_HOUR_UTC and logs one line', async () => {
		const { pkcs1 } = await testKeys();
		const github = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ 'searchAnalytics/query', json( { rows: [] } ) ],
			[ 'GET /webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps', json( {} ) ],
			[ '/installation', json( { id: 9 } ) ],
			[ '/access_tokens', json( { token: 'ghs_test' }, 201 ) ],
			[ '/graphql', json( { data: { repository: { ref: { target: { oid: 'head1', tree: { oid: 'tree1' } } }, object: null } } } ) ],
			[ 'POST /git/trees', json( { sha: 'tree2' }, 201 ) ],
			[ 'POST /git/commits', json( { sha: 'commit2' }, 201 ) ],
			[ 'POST /git/refs', json( {}, 201 ) ],
			[ 'POST /pulls', json( { number: 3, html_url: 'https://github.com/acme/data/pull/3', node_id: 'PR_x' }, 201 ) ],
			[ 'PUT /pulls/3/merge', json( { merged: true } ) ],
			[ 'DELETE /git/refs/heads/', new Response( null, { status: 204 } ) ],
		] );
		vi.mocked( globalThis.fetch ).mockImplementation( github.fetch );
		await worker.scheduled( at( '2026-12-12T11:07:00Z' ), { ...testEnv, DATA_REPO: 'acme/data', DATA_APP_ID: '123', DATA_APP_PRIVATE_KEY: pkcs1 } );
		expect( logs.find( ( l ) => l.event === 'pull' ) ).toMatchObject( { ok: true, mode: 'daily', property: 'example.com', dates: [ '2026-12-10', '2026-12-09' ], pr: { number: 3, merged: 'merged' } } );
		expect( ( github.to( '/git/trees' )[ 0 ]!.body as { tree: { path: string }[] } ).tree.map( ( t ) => t.path ) ).toContain( 'search-console/example.com/daily/2026-12-10/pages.csv' );
		expect( github.calls.length ).toBeLessThanOrEqual( 50 );
	} );

	it( 'backfills in the other hours, and stops asking once nothing is missing', async () => {
		const { pkcs1 } = await testKeys();
		const github = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ 'searchAnalytics/query', json( { rows: [ { keys: [ '2026-12-09' ], clicks: 0, impressions: 3, ctr: 0, position: 30 } ] } ) ],
			[ '/installation', json( { id: 9 } ) ],
			[ '/access_tokens', json( { token: 'ghs_test' }, 201 ) ],
			[ '/graphql', json( { data: { repository: { ref: { target: { oid: 'head1', tree: { oid: 'tree1' } } }, object: { entries: [ { name: '2026-12-09' } ] } } } } ) ],
		] );
		vi.mocked( globalThis.fetch ).mockImplementation( github.fetch );
		const e = { ...testEnv, DATA_REPO: 'acme/data', DATA_APP_ID: '123', DATA_APP_PRIVATE_KEY: pkcs1 };
		await worker.scheduled( at( '2026-12-12T12:07:00Z' ), e );
		expect( logs.find( ( l ) => l.event === 'pull' ) ).toMatchObject( { ok: true, mode: 'backfill', complete: true } );
		const first = github.calls.length;
		await worker.scheduled( at( '2026-12-12T13:07:00Z' ), e );
		expect( github.calls.length ).toBe( first );
	} );

	it( 'fails the run, with one log line, when the App cannot reach the repo', async () => {
		const { pkcs1 } = await testKeys();
		vi.mocked( globalThis.fetch ).mockImplementation( fakeFetch( [ [ '/installation', json( { message: 'Not Found' }, 404 ) ] ] ).fetch );
		await expect( worker.scheduled( at( '2026-12-12T11:07:00Z' ), { ...testEnv, DATA_REPO: 'acme/data', DATA_APP_ID: '123', DATA_APP_PRIVATE_KEY: pkcs1 } ) ).rejects.toThrow( /installation on acme\/data/ );
		expect( logs.find( ( l ) => l.event === 'pull' ) ).toMatchObject( { ok: false, mode: 'daily' } );
	} );
} );
