// Shared by the tests: a throwaway RSA key in the two PEM shapes the Worker
// meets, and a fetch that answers from a list of routes and records calls.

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

// Routes are tried in order: `"METHOD url-part"` or just `"url-part"`.
// A request no route matches fails the test.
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
			if ( ( ! method || method === call.method ) && call.url.includes( part ) ) {
				return typeof answer === 'function' ? answer( call ) : answer.clone();
			}
		}
		throw new Error( `unexpected request: ${ call.method } ${ call.url }` );
	};
	return { fetch: fetcher as typeof fetch, calls, to: ( part ) => calls.filter( ( c ) => c.url.includes( part ) ) };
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

let keys: Promise<{ pkcs8: string; pkcs1: string; der: Uint8Array }> | undefined;

// One 2048-bit key for the whole run: PKCS#8 as Google hands them out, and
// the same key as PKCS#1, the shape of a GitHub App's .pem.
export function testKeys(): Promise<{ pkcs8: string; pkcs1: string; der: Uint8Array }> {
	keys ??= ( async () => {
		const pair = await crypto.subtle.generateKey( { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array( [ 1, 0, 1 ] ), hash: 'SHA-256' }, true, [ 'sign', 'verify' ] ) as CryptoKeyPair;
		const der = new Uint8Array( await crypto.subtle.exportKey( 'pkcs8', pair.privateKey ) as ArrayBuffer );
		// A 2048-bit PKCS#8 key is a 26-byte envelope around the PKCS#1 key.
		return { pkcs8: pem( 'PRIVATE KEY', der ), pkcs1: pem( 'RSA PRIVATE KEY', der.slice( 26 ) ), der };
	} )();
	return keys;
}

export async function serviceAccountKey(): Promise<string> {
	const { pkcs8 } = await testKeys();
	return JSON.stringify( { type: 'service_account', client_email: 'pull@example.iam.gserviceaccount.com', private_key: pkcs8, token_uri: 'https://oauth2.googleapis.com/token' } );
}

export const googleToken = (): Response => json( { access_token: 'google-token', expires_in: 3600, token_type: 'Bearer' } );
