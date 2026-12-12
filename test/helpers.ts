// Shared by the tests: a throwaway service account key, and a fetch that
// answers from a list of routes and records calls.

export interface Call {
	method: string;
	url: string;
	body: unknown;
	headers: Headers;
}

type Answer = Response | ( ( call: Call ) => Response | Promise<Response> );

export interface FakeFetch {
	fetch: typeof fetch;
	calls: Call[];
	// Calls whose URL contains the text.
	to( part: string ): Call[];
}

// Routes are tried in order: `"METHOD url-part"` or just `"url-part"`; a
// part ending in `$` must be the end of the URL. A request no route matches
// fails the test.
const matches = ( url: string, part: string ): boolean => ( part.endsWith( '$' ) ? url.endsWith( part.slice( 0, -1 ) ) : url.includes( part ) );

export function fakeFetch( routes: [ string, Answer ][] ): FakeFetch {
	const calls: Call[] = [];
	const fetcher = async ( input: RequestInfo | URL, init?: RequestInit ): Promise<Response> => {
		const request = new Request( input, init );
		const text = await request.text();
		let body: unknown = text;
		try {
			body = text ? JSON.parse( text ) : undefined;
		} catch {
			// Form bodies stay text.
		}
		const call: Call = { method: request.method, url: request.url, body, headers: request.headers };
		calls.push( call );
		for ( const [ pattern, answer ] of routes ) {
			const [ method, part ] = pattern.includes( ' ' ) ? pattern.split( ' ' ) as [ string, string ] : [ '', pattern ];
			if ( ( ! method || method === call.method ) && matches( call.url, part ) ) {
				return typeof answer === 'function' ? answer( call ) : answer.clone();
			}
		}
		throw new Error( `unexpected request: ${ call.method } ${ call.url }` );
	};
	return { fetch: fetcher as typeof fetch, calls, to: ( part ) => calls.filter( ( c ) => matches( c.url, part ) ) };
}

export const json = ( body: unknown, status = 200 ): Response => Response.json( body, { status } );

const pem = ( label: string, der: Uint8Array ): string => {
	let bin = '';
	for ( const b of der ) {
		bin += String.fromCharCode( b );
	}
	const lines = btoa( bin ).match( /.{1,64}/g )!.join( '\n' );
	return `-----BEGIN ${ label }-----\n${ lines }\n-----END ${ label }-----\n`;
};

let keys: Promise<{ pkcs8: string; der: Uint8Array }> | undefined;

// One 2048-bit key for the whole run, as PKCS#8, the way Google hands them out.
export function testKeys(): Promise<{ pkcs8: string; der: Uint8Array }> {
	keys ??= ( async () => {
		const pair = await crypto.subtle.generateKey( { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array( [ 1, 0, 1 ] ), hash: 'SHA-256' }, true, [ 'sign', 'verify' ] ) as CryptoKeyPair;
		const der = new Uint8Array( await crypto.subtle.exportKey( 'pkcs8', pair.privateKey ) as ArrayBuffer );
		return { pkcs8: pem( 'PRIVATE KEY', der ), der };
	} )();
	return keys;
}

export const SERVICE_ACCOUNT = 'reader@example.iam.gserviceaccount.com';

export async function serviceAccountKey(): Promise<string> {
	const { pkcs8 } = await testKeys();
	return JSON.stringify( { type: 'service_account', client_email: SERVICE_ACCOUNT, private_key: pkcs8, token_uri: 'https://oauth2.googleapis.com/token' } );
}

export const googleToken = (): Response => json( { access_token: 'google-token', expires_in: 3600, token_type: 'Bearer' } );

// What sites.list answers in the tests: two properties that can be read and
// one that is listed but not verified.
export const SITES = [
	{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteRestrictedUser' },
	{ siteUrl: 'https://shop.example.org/', permissionLevel: 'siteFullUser' },
	{ siteUrl: 'sc-domain:unverified.example', permissionLevel: 'siteUnverifiedUser' },
];
export const sitesList = (): Response => json( { siteEntry: SITES } );
// The route for sites.list alone: its URL ends at /sites.
export const SITES_ROUTE = 'GET /webmasters/v3/sites$';
