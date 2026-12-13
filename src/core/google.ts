// Signing in to Google as a service account, and calling its APIs. Web
// Crypto and fetch only. An access token is kept in memory until a minute
// before it expires; nothing is written anywhere.

import { b64url, pemToPkcs8, utf8 } from './keys.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export type Fetch = typeof fetch;

export class GoogleError extends Error {
	readonly status: number;
	readonly reason: string;
	constructor( status: number, reason: string, message: string ) {
		super( message );
		this.name = 'GoogleError';
		this.status = status;
		this.reason = reason;
	}
}

export interface ServiceAccountKey {
	client_email: string;
	private_key: string;
	token_uri?: string;
}

const tokens = new Map<string, { token: string; expires: number }>();

// For tests: forget every cached token.
export function forgetTokens(): void {
	tokens.clear();
}

export function parseKey( json: string ): ServiceAccountKey {
	let key: Partial<ServiceAccountKey>;
	try {
		key = JSON.parse( json ) as Partial<ServiceAccountKey>;
	} catch {
		// The length tells a key cut short (a pasted file keeps only its first
		// line in some prompts) from one that is the wrong thing altogether.
		throw new Error( `GOOGLE_SERVICE_ACCOUNT_KEY is not JSON (it is ${ json.length } character${ json.length === 1 ? '' : 's' } long): use the whole service account key file` );
	}
	if ( ! key || ! key.client_email || ! key.private_key ) {
		throw new Error( 'GOOGLE_SERVICE_ACCOUNT_KEY has no client_email or private_key: use the whole service account key file' );
	}
	return key as ServiceAccountKey;
}

export async function accessToken( serviceAccountKey: string, scope: string, fetcher: Fetch = fetch, now = Date.now() ): Promise<string> {
	const key = parseKey( serviceAccountKey );
	const id = `${ key.client_email } ${ scope }`;
	const cached = tokens.get( id );
	if ( cached && cached.expires - 60_000 > now ) {
		return cached.token;
	}
	const iat = Math.floor( now / 1000 );
	const header = b64url( utf8( JSON.stringify( { alg: 'RS256', typ: 'JWT' } ) ) );
	const claims = b64url( utf8( JSON.stringify( { iss: key.client_email, scope, aud: TOKEN_URL, iat, exp: iat + 3600 } ) ) );
	const signer = await crypto.subtle.importKey( 'pkcs8', pemToPkcs8( key.private_key ), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [ 'sign' ] );
	const signature = await crypto.subtle.sign( 'RSASSA-PKCS1-v1_5', signer, utf8( `${ header }.${ claims }` ) );
	const assertion = `${ header }.${ claims }.${ b64url( new Uint8Array( signature ) ) }`;
	const res = await fetcher( key.token_uri || TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams( { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion } ).toString(),
	} );
	if ( ! res.ok ) {
		throw await googleError( res, 'Google sign-in for the service account' );
	}
	const body = await res.json() as { access_token: string; expires_in: number };
	tokens.set( id, { token: body.access_token, expires: now + body.expires_in * 1000 } );
	return body.access_token;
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

export interface GoogleApi {
	// The service account's email, for messages that tell someone what to add where.
	email: string;
	// The HTTP status of the last answer, for the call log. 0 before any call.
	lastStatus: number;
	call( method: string, url: string, what: string, body?: unknown ): Promise<unknown>;
}

// One signed-in caller for one scope. `what` names the API method in errors.
export function googleApi( { serviceAccountKey, scope, fetcher = fetch }: { serviceAccountKey: string; scope: string; fetcher?: Fetch } ): GoogleApi {
	const api: GoogleApi = {
		email: parseKey( serviceAccountKey ).client_email,
		lastStatus: 0,
		async call( method, url, what, body ) {
			const token = await accessToken( serviceAccountKey, scope, fetcher );
			const res = await fetcher( url, {
				method,
				headers: { Authorization: `Bearer ${ token }`, ...( body === undefined ? {} : { 'Content-Type': 'application/json' } ) },
				...( body === undefined ? {} : { body: JSON.stringify( body ) } ),
			} );
			api.lastStatus = res.status;
			if ( ! res.ok ) {
				throw await googleError( res, what );
			}
			// Some methods (sitemaps.submit, sitemaps.delete) answer with an empty body.
			const text = await res.text();
			return text ? JSON.parse( text ) as unknown : {};
		},
	};
	return api;
}
