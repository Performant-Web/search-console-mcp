// Encoding helpers for the service-account sign-in. Web standards only.

export const utf8 = ( s: string ): Uint8Array<ArrayBuffer> => new TextEncoder().encode( s );

export function b64url( bytes: Uint8Array ): string {
	let bin = '';
	for ( const b of bytes ) {
		bin += String.fromCharCode( b );
	}
	return btoa( bin ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/, '' );
}

// The private key of a Google service account is a PKCS#8 PEM ("BEGIN
// PRIVATE KEY"), which is what Web Crypto imports. A key pasted with literal
// "\n" is accepted.
export function pemToPkcs8( pem: string ): Uint8Array<ArrayBuffer> {
	const m = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec( String( pem ).replace( /\\n/g, '\n' ) );
	if ( ! m ) {
		throw new Error( 'the service account key has no "BEGIN PRIVATE KEY" block: use the JSON key file as Google made it' );
	}
	const bin = atob( m[ 1 ]!.replace( /\s+/g, '' ) );
	const out = new Uint8Array( bin.length );
	for ( let i = 0; i < bin.length; i++ ) {
		out[ i ] = bin.charCodeAt( i );
	}
	return out;
}
