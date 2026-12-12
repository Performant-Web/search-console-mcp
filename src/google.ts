// Google Search Console, as the deployment's service account. Web Crypto and
// fetch only. The access token is cached in the isolate until a minute before
// it expires; nothing is written anywhere.

import { b64url, pemToPkcs8, utf8 } from './keys';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
// The full scope, so the write tools work once the service account is a Full
// user of the property. While it is Restricted, Google refuses writes.
const SCOPE = 'https://www.googleapis.com/auth/webmasters';
const WEBMASTERS = 'https://www.googleapis.com/webmasters/v3';
const INSPECT = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';

export type Fetch = typeof fetch;

export class GoogleError extends Error {
	constructor( readonly status: number, readonly reason: string, message: string ) {
		super( message );
		this.name = 'GoogleError';
	}
}

interface ServiceAccountKey {
	client_email: string;
	private_key: string;
	token_uri?: string;
}

let cached: { email: string; token: string; expires: number } | null = null;

// For tests: forget the cached token.
export function forgetToken(): void {
	cached = null;
}

export function parseKey( json: string ): ServiceAccountKey {
	let key: Partial<ServiceAccountKey>;
	try {
		key = JSON.parse( json ) as Partial<ServiceAccountKey>;
	} catch {
		throw new Error( 'GOOGLE_SA_KEY is not JSON: paste the whole service account key file' );
	}
	if ( ! key.client_email || ! key.private_key ) {
		throw new Error( 'GOOGLE_SA_KEY has no client_email or private_key: paste the whole service account key file' );
	}
	return key as ServiceAccountKey;
}

export async function accessToken( saKey: string, fetcher: Fetch = fetch, now = Date.now() ): Promise<string> {
	const key = parseKey( saKey );
	if ( cached && cached.email === key.client_email && cached.expires - 60_000 > now ) {
		return cached.token;
	}
	const iat = Math.floor( now / 1000 );
	const header = b64url( utf8( JSON.stringify( { alg: 'RS256', typ: 'JWT' } ) ) );
	const claims = b64url( utf8( JSON.stringify( { iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 } ) ) );
	const signer = await crypto.subtle.importKey( 'pkcs8', pemToPkcs8( key.private_key ), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [ 'sign' ] );
	const signature = await crypto.subtle.sign( 'RSASSA-PKCS1-v1_5', signer, utf8( `${ header }.${ claims }` ) );
	const assertion = `${ header }.${ claims }.${ b64url( new Uint8Array( signature ) ) }`;
	const res = await fetcher( key.token_uri || TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams( { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion } ),
	} );
	if ( ! res.ok ) {
		throw await googleError( res, 'Google sign-in for the service account' );
	}
	const body = await res.json() as { access_token: string; expires_in: number };
	cached = { email: key.client_email, token: body.access_token, expires: now + body.expires_in * 1000 };
	return cached.token;
}

// Google's error body is { error: { code, message, status, errors: [ { reason } ] } }.
async function googleError( res: Response, what: string ): Promise<GoogleError> {
	let message = res.statusText;
	let reason = '';
	try {
		const body = await res.json() as { error?: { message?: string; status?: string; errors?: { reason?: string }[] } | string; error_description?: string };
		if ( typeof body.error === 'string' ) {
			reason = body.error;
			message = body.error_description || body.error;
		} else if ( body.error ) {
			reason = body.error.status || body.error.errors?.[ 0 ]?.reason || '';
			message = body.error.message || message;
		}
	} catch {
		// Not JSON: keep the status text.
	}
	return new GoogleError( res.status, reason, `${ what }: Google answered ${ res.status }${ reason ? ` ${ reason }` : '' }: ${ message }` );
}

export interface Google {
	siteUrl: string;
	// The HTTP status of the last answer, for the call log.
	lastStatus: number;
	searchAnalytics( body: Record<string, unknown> ): Promise<SearchAnalyticsResponse>;
	inspectUrl( inspectionUrl: string, languageCode?: string ): Promise<unknown>;
	sitemapsList( sitemapIndex?: string ): Promise<{ sitemap?: SitemapEntry[] }>;
	sitemapsGet( feedpath: string ): Promise<unknown>;
	sitemapsSubmit( feedpath: string ): Promise<unknown>;
	sitemapsDelete( feedpath: string ): Promise<unknown>;
	siteInfo(): Promise<unknown>;
}

export interface SearchAnalyticsRow {
	keys?: string[];
	clicks: number;
	impressions: number;
	ctr: number;
	position: number;
}

export interface SearchAnalyticsResponse {
	rows?: SearchAnalyticsRow[];
	responseAggregationType?: string;
}

export interface SitemapEntry {
	path: string;
	type?: string;
	isSitemapsIndex?: boolean;
	[ key: string ]: unknown;
}

export function google( { saKey, siteUrl, fetcher = fetch }: { saKey: string; siteUrl: string; fetcher?: Fetch } ): Google {
	const site = `${ WEBMASTERS }/sites/${ encodeURIComponent( siteUrl ) }`;
	const api: Google = {
		siteUrl,
		lastStatus: 0,
		searchAnalytics: ( body ) => call( 'POST', `${ site }/searchAnalytics/query`, 'searchanalytics.query', body ) as Promise<SearchAnalyticsResponse>,
		inspectUrl: ( inspectionUrl, languageCode ) => call( 'POST', INSPECT, 'urlInspection.index.inspect', { inspectionUrl, siteUrl, ...( languageCode ? { languageCode } : {} ) } ),
		sitemapsList: ( sitemapIndex ) => call( 'GET', `${ site }/sitemaps${ sitemapIndex ? `?sitemapIndex=${ encodeURIComponent( sitemapIndex ) }` : '' }`, 'sitemaps.list' ) as Promise<{ sitemap?: SitemapEntry[] }>,
		sitemapsGet: ( feedpath ) => call( 'GET', `${ site }/sitemaps/${ encodeURIComponent( feedpath ) }`, 'sitemaps.get' ),
		sitemapsSubmit: ( feedpath ) => call( 'PUT', `${ site }/sitemaps/${ encodeURIComponent( feedpath ) }`, 'sitemaps.submit' ),
		sitemapsDelete: ( feedpath ) => call( 'DELETE', `${ site }/sitemaps/${ encodeURIComponent( feedpath ) }`, 'sitemaps.delete' ),
		siteInfo: () => call( 'GET', site, 'sites.get' ),
	};

	async function call( method: string, url: string, what: string, body?: unknown ): Promise<unknown> {
		const token = await accessToken( saKey, fetcher );
		const res = await fetcher( url, {
			method,
			headers: { Authorization: `Bearer ${ token }`, ...( body === undefined ? {} : { 'Content-Type': 'application/json' } ) },
			...( body === undefined ? {} : { body: JSON.stringify( body ) } ),
		} );
		api.lastStatus = res.status;
		if ( ! res.ok ) {
			throw await googleError( res, what );
		}
		// sitemaps.submit and sitemaps.delete answer with an empty body.
		const text = await res.text();
		return text ? JSON.parse( text ) as unknown : {};
	}

	return api;
}
