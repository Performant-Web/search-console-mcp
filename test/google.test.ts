import { beforeEach, describe, expect, it } from 'vitest';
import { GoogleError, accessToken, forgetToken, google, parseKey } from '../src/google';
import { pemToPkcs8 } from '../src/keys';
import { fakeFetch, googleToken, json, serviceAccountKey, testKeys } from './helpers';

beforeEach( forgetToken );

describe( 'keys', () => {
	it( 'wraps a PKCS#1 key (a GitHub App .pem) into the same PKCS#8 bytes', async () => {
		const { pkcs1, pkcs8, der } = await testKeys();
		expect( pemToPkcs8( pkcs1 ) ).toEqual( der );
		expect( pemToPkcs8( pkcs8 ) ).toEqual( der );
	} );

	it( 'accepts a key pasted with literal \\n', async () => {
		const { pkcs8, der } = await testKeys();
		expect( pemToPkcs8( pkcs8.replace( /\n/g, '\\n' ) ) ).toEqual( der );
	} );

	it( 'says what is wrong with a bad service account key', () => {
		expect( () => parseKey( 'not json' ) ).toThrow( /paste the whole service account key file/ );
		expect( () => parseKey( '{"type":"service_account"}' ) ).toThrow( /client_email or private_key/ );
	} );
} );

describe( 'accessToken', () => {
	it( 'signs a JWT for the service account and caches the token', async () => {
		const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', googleToken() ] ] );
		const key = await serviceAccountKey();
		const now = Date.parse( '2026-12-12T11:07:00Z' );
		expect( await accessToken( key, net.fetch, now ) ).toBe( 'google-token' );
		expect( await accessToken( key, net.fetch, now + 30 * 60_000 ) ).toBe( 'google-token' );
		expect( net.calls ).toHaveLength( 1 );

		const form = new URLSearchParams( String( net.calls[ 0 ]!.body ) );
		expect( form.get( 'grant_type' ) ).toBe( 'urn:ietf:params:oauth:grant-type:jwt-bearer' );
		const [ , claims ] = form.get( 'assertion' )!.split( '.' );
		const payload = JSON.parse( atob( claims!.replace( /-/g, '+' ).replace( /_/g, '/' ) ) ) as Record<string, unknown>;
		expect( payload ).toMatchObject( { iss: 'pull@example.iam.gserviceaccount.com', aud: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/webmasters' } );
	} );

	it( 'asks again once the token is about to expire', async () => {
		const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', googleToken() ] ] );
		const key = await serviceAccountKey();
		const now = Date.parse( '2026-12-12T11:07:00Z' );
		await accessToken( key, net.fetch, now );
		await accessToken( key, net.fetch, now + 59.5 * 60_000 );
		expect( net.calls ).toHaveLength( 2 );
	} );

	it( 'reports a refused sign-in', async () => {
		const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', json( { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400 ) ] ] );
		await expect( accessToken( await serviceAccountKey(), net.fetch ) ).rejects.toThrow( /400 invalid_grant: Invalid JWT Signature/ );
	} );
} );

describe( 'the API', () => {
	it( 'sends each method to its URL for the configured property', async () => {
		const net = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ 'PUT /sitemaps/', new Response( null, { status: 204 } ) ],
			[ 'DELETE /sitemaps/', new Response( null, { status: 204 } ) ],
			[ 'googleapis.com', json( { ok: true } ) ],
		] );
		const api = google( { saKey: await serviceAccountKey(), siteUrl: 'sc-domain:example.com', fetcher: net.fetch } );
		await api.searchAnalytics( { startDate: '2026-12-01', endDate: '2026-12-02' } );
		await api.inspectUrl( 'https://example.com/a' );
		await api.sitemapsList();
		await api.sitemapsGet( 'https://example.com/sitemap.xml' );
		expect( await api.sitemapsSubmit( 'https://example.com/sitemap.xml' ) ).toEqual( {} );
		await api.sitemapsDelete( 'https://example.com/sitemap.xml' );
		await api.siteInfo();

		const site = 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com';
		expect( net.calls.slice( 1 ).map( ( c ) => `${ c.method } ${ c.url }` ) ).toEqual( [
			`POST ${ site }/searchAnalytics/query`,
			'POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
			`GET ${ site }/sitemaps`,
			`GET ${ site }/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml`,
			`PUT ${ site }/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml`,
			`DELETE ${ site }/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml`,
			`GET ${ site }`,
		] );
		expect( net.calls[ 2 ]!.body ).toEqual( { inspectionUrl: 'https://example.com/a', siteUrl: 'sc-domain:example.com' } );
		expect( net.calls[ 1 ]!.headers.get( 'Authorization' ) ).toBe( 'Bearer google-token' );
		expect( api.lastStatus ).toBe( 200 );
	} );

	it( 'turns Google\'s error body into a GoogleError', async () => {
		const net = fakeFetch( [
			[ 'oauth2.googleapis.com/token', googleToken() ],
			[ 'googleapis.com', json( { error: { code: 403, message: "User does not have sufficient permission for site 'sc-domain:example.com'.", status: 'PERMISSION_DENIED' } }, 403 ) ],
		] );
		const api = google( { saKey: await serviceAccountKey(), siteUrl: 'sc-domain:example.com', fetcher: net.fetch } );
		const error = await api.siteInfo().catch( ( e: unknown ) => e );
		expect( error ).toBeInstanceOf( GoogleError );
		expect( ( error as GoogleError ).status ).toBe( 403 );
		expect( ( error as GoogleError ).message ).toBe( "sites.get: Google answered 403 PERMISSION_DENIED: User does not have sufficient permission for site 'sc-domain:example.com'." );
		expect( api.lastStatus ).toBe( 403 );
	} );
} );
