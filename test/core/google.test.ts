import { beforeEach, describe, expect, it } from 'vitest';
import { GoogleError, accessToken, forgetTokens, parseKey } from '../../src/core/google.js';
import { pemToPkcs8 } from '../../src/core/keys.js';
import { SiteRefused, forgetSites, searchConsole } from '../../src/core/search-console/client.js';
import { InvalidInput } from '../../src/core/tool.js';
import { SERVICE_ACCOUNT, SITES, SITES_ROUTE, fakeFetch, googleToken, json, serviceAccountKey, sitesList, testKeys } from '../helpers.js';

const SCOPE = 'https://www.googleapis.com/auth/webmasters';

beforeEach( () => {
	forgetTokens();
	forgetSites();
} );

describe( 'keys', () => {
	it( 'reads the PEM of a service account key, also when pasted with literal \\n', async () => {
		const { pkcs8, der } = await testKeys();
		expect( pemToPkcs8( pkcs8 ) ).toEqual( der );
		expect( pemToPkcs8( pkcs8.replace( /\n/g, '\\n' ) ) ).toEqual( der );
	} );

	it( 'says what is wrong with a bad service account key', () => {
		expect( () => parseKey( 'not json' ) ).toThrow( /GOOGLE_SERVICE_ACCOUNT_KEY is not JSON \(it is 8 characters long\)/ );
		// A key file pasted into a one-line prompt: only its first line arrived.
		expect( () => parseKey( '{' ) ).toThrow( /GOOGLE_SERVICE_ACCOUNT_KEY is not JSON \(it is 1 character long\)/ );
		expect( () => parseKey( '{"type":"service_account"}' ) ).toThrow( /client_email or private_key/ );
		expect( () => pemToPkcs8( 'nonsense' ) ).toThrow( /BEGIN PRIVATE KEY/ );
	} );
} );

describe( 'accessToken', () => {
	it( 'signs a JWT for the service account and caches the token per scope', async () => {
		const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', googleToken() ] ] );
		const key = await serviceAccountKey();
		const now = Date.parse( '2026-12-12T11:07:00Z' );
		expect( await accessToken( key, SCOPE, net.fetch, now ) ).toBe( 'google-token' );
		expect( await accessToken( key, SCOPE, net.fetch, now + 30 * 60_000 ) ).toBe( 'google-token' );
		expect( net.calls ).toHaveLength( 1 );

		const form = new URLSearchParams( String( net.calls[ 0 ]!.body ) );
		expect( form.get( 'grant_type' ) ).toBe( 'urn:ietf:params:oauth:grant-type:jwt-bearer' );
		const [ , claims ] = form.get( 'assertion' )!.split( '.' );
		const payload = JSON.parse( atob( claims!.replace( /-/g, '+' ).replace( /_/g, '/' ) ) ) as Record<string, unknown>;
		expect( payload ).toMatchObject( { iss: SERVICE_ACCOUNT, aud: 'https://oauth2.googleapis.com/token', scope: SCOPE } );

		await accessToken( key, 'https://www.googleapis.com/auth/analytics.readonly', net.fetch, now );
		expect( net.calls ).toHaveLength( 2 );
	} );

	it( 'asks again once the token is about to expire', async () => {
		const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', googleToken() ] ] );
		const key = await serviceAccountKey();
		const now = Date.parse( '2026-12-12T11:07:00Z' );
		await accessToken( key, SCOPE, net.fetch, now );
		await accessToken( key, SCOPE, net.fetch, now + 59.5 * 60_000 );
		expect( net.calls ).toHaveLength( 2 );
	} );

	it( 'reports a refused sign-in', async () => {
		const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', json( { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400 ) ] ] );
		await expect( accessToken( await serviceAccountKey(), SCOPE, net.fetch ) ).rejects.toThrow( /400 invalid_grant: Invalid JWT Signature/ );
	} );
} );

describe( 'the Search Console API', () => {
	it( 'sends each method to its URL for the site it was given', async () => {
		const net = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ SITES_ROUTE, sitesList() ],
			[ 'PUT /sitemaps/', new Response( null, { status: 204 } ) ],
			[ 'DELETE /sitemaps/', new Response( null, { status: 204 } ) ],
			[ 'googleapis.com', json( { ok: true } ) ],
		] );
		const sc = searchConsole( { serviceAccountKey: await serviceAccountKey(), fetcher: net.fetch } );
		const one = 'sc-domain:example.com';
		const two = 'https://shop.example.org/';
		expect( await sc.sites() ).toEqual( SITES );
		await sc.searchAnalytics( one, { startDate: '2026-12-01', endDate: '2026-12-02' } );
		await sc.inspectUrl( two, 'https://shop.example.org/a' );
		await sc.sitemapsList( one );
		await sc.sitemapsGet( two, 'https://shop.example.org/sitemap.xml' );
		expect( await sc.sitemapsSubmit( one, 'https://example.com/sitemap.xml' ) ).toEqual( {} );
		await sc.sitemapsDelete( one, 'https://example.com/sitemap.xml' );
		await sc.site( two );

		const root = 'https://www.googleapis.com/webmasters/v3/sites';
		const a = `${ root }/sc-domain%3Aexample.com`;
		const b = `${ root }/https%3A%2F%2Fshop.example.org%2F`;
		expect( net.calls.slice( 1 ).map( ( c ) => `${ c.method } ${ c.url }` ) ).toEqual( [
			`GET ${ root }`,
			`POST ${ a }/searchAnalytics/query`,
			'POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
			`GET ${ a }/sitemaps`,
			`GET ${ b }/sitemaps/https%3A%2F%2Fshop.example.org%2Fsitemap.xml`,
			`PUT ${ a }/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml`,
			`DELETE ${ a }/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml`,
			`GET ${ b }`,
		] );
		expect( net.to( 'index:inspect' )[ 0 ]!.body ).toEqual( { inspectionUrl: 'https://shop.example.org/a', siteUrl: two } );
		expect( net.calls[ 1 ]!.headers.get( 'Authorization' ) ).toBe( 'Bearer google-token' );
		expect( sc.api.lastStatus ).toBe( 200 );
	} );

	it( 'turns Google\'s error body into a GoogleError', async () => {
		const net = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ 'googleapis.com', json( { error: { code: 403, message: "User does not have sufficient permission for site 'sc-domain:example.com'.", status: 'PERMISSION_DENIED' } }, 403 ) ],
		] );
		const sc = searchConsole( { serviceAccountKey: await serviceAccountKey(), fetcher: net.fetch } );
		const error = await sc.site( 'sc-domain:example.com' ).catch( ( e: unknown ) => e );
		expect( error ).toBeInstanceOf( GoogleError );
		expect( ( error as GoogleError ).status ).toBe( 403 );
		expect( ( error as GoogleError ).message ).toBe( "sites.get: Google answered 403 PERMISSION_DENIED: User does not have sufficient permission for site 'sc-domain:example.com'." );
		expect( sc.api.lastStatus ).toBe( 403 );
	} );
} );

describe( 'which sites are allowed', () => {
	async function setup( answers: unknown[] ) {
		let clock = Date.parse( '2026-12-12T11:07:00Z' );
		let n = 0;
		const net = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ SITES_ROUTE, () => json( answers[ Math.min( n++, answers.length - 1 ) ] ) ],
		] );
		const sc = searchConsole( { serviceAccountKey: await serviceAccountKey(), fetcher: net.fetch, now: () => clock } );
		return { net, sc, tick: ( ms: number ) => ( clock += ms ) };
	}
	const listCalls = ( net: { to( part: string ): unknown[] } ): number => net.to( '/webmasters/v3/sites$' ).length;

	it( 'lets through a site in the credential\'s list, reading the list once', async () => {
		const { net, sc } = await setup( [ { siteEntry: SITES } ] );
		expect( await sc.allowed( 'sc-domain:example.com' ) ).toBe( 'sc-domain:example.com' );
		expect( await sc.allowed( 'https://shop.example.org/' ) ).toBe( 'https://shop.example.org/' );
		expect( listCalls( net ) ).toBe( 1 );
	} );

	it( 'refuses a site that is not in the list, naming the ones that are and the account to add', async () => {
		const { sc } = await setup( [ { siteEntry: SITES } ] );
		const error = await sc.allowed( 'sc-domain:other.com' ).catch( ( e: unknown ) => e );
		expect( error ).toBeInstanceOf( SiteRefused );
		expect( error ).toBeInstanceOf( InvalidInput );
		expect( ( error as Error ).message ).toBe( `siteUrl: "sc-domain:other.com" is not a property this service account can read, so nothing was asked about it. It can read: sc-domain:example.com, https://shop.example.org/. To add one, make ${ SERVICE_ACCOUNT } a user of the property in Search Console (Settings, Users and permissions).` );
	} );

	it.each( [ 'sc-domain:unverified.example', 'sc-domain:EXAMPLE.com', 'https://shop.example.org', 'example.com' ] )( 'refuses %s: unverified, or not written as listed', async ( site ) => {
		const { sc } = await setup( [ { siteEntry: SITES } ] );
		await expect( sc.allowed( site ) ).rejects.toBeInstanceOf( SiteRefused );
	} );

	it.each( [ undefined, '', '  ', 42, [ 'sc-domain:example.com' ] ] )( 'refuses %j without asking Google anything', async ( site ) => {
		const { net, sc } = await setup( [ { siteEntry: SITES } ] );
		await expect( sc.allowed( site ) ).rejects.toThrow( /^siteUrl: required/ );
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'reads the list again before refusing, in case the site was just added', async () => {
		const { net, sc } = await setup( [ { siteEntry: SITES.slice( 0, 1 ) }, { siteEntry: SITES } ] );
		await sc.allowed( 'sc-domain:example.com' );
		expect( await sc.allowed( 'https://shop.example.org/' ) ).toBe( 'https://shop.example.org/' );
		expect( listCalls( net ) ).toBe( 2 );
	} );

	it( 'stops trusting the list after five minutes, so a removed site is refused', async () => {
		const { net, sc, tick } = await setup( [ { siteEntry: SITES }, { siteEntry: SITES.slice( 0, 1 ) } ] );
		await sc.allowed( 'https://shop.example.org/' );
		tick( 5 * 60_000 + 1 );
		await expect( sc.allowed( 'https://shop.example.org/' ) ).rejects.toBeInstanceOf( SiteRefused );
		expect( listCalls( net ) ).toBe( 2 );
	} );

	it( 'says so when the service account has no property at all', async () => {
		const { sc } = await setup( [ {} ] );
		await expect( sc.allowed( 'sc-domain:example.com' ) ).rejects.toThrow( /It cannot read any property yet/ );
	} );
} );
