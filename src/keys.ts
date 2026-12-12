// Key and encoding helpers shared by the Google and GitHub sign-ins.

export const utf8 = ( s: string ): Uint8Array<ArrayBuffer> => new TextEncoder().encode( s );

export function b64url( bytes: Uint8Array ): string {
	let bin = '';
	for ( const b of bytes ) {
		bin += String.fromCharCode( b );
	}
	return btoa( bin ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/, '' );
}

function b64ToBytes( b64: string ): Uint8Array<ArrayBuffer> {
	const bin = atob( b64 );
	const out = new Uint8Array( bin.length );
	for ( let i = 0; i < bin.length; i++ ) {
		out[ i ] = bin.charCodeAt( i );
	}
	return out;
}

function derLength( n: number ): number[] {
	if ( n < 0x80 ) {
		return [ n ];
	}
	const bytes: number[] = [];
	while ( n > 0 ) {
		bytes.unshift( n & 0xff );
		n >>= 8;
	}
	return [ 0x80 | bytes.length, ...bytes ];
}

// Web Crypto imports only PKCS#8. Google's keys are PKCS#8 ("BEGIN PRIVATE
// KEY"); GitHub hands out PKCS#1 ("BEGIN RSA PRIVATE KEY"), which is wrapped
// in the PKCS#8 envelope here. A key pasted with literal "\n" is accepted.
export function pemToPkcs8( pem: string ): Uint8Array<ArrayBuffer> {
	const m = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END \1?PRIVATE KEY-----/.exec( String( pem ).replace( /\\n/g, '\n' ) );
	if ( ! m ) {
		throw new Error( 'not a PEM private key' );
	}
	const body = b64ToBytes( m[ 2 ]!.replace( /\s+/g, '' ) );
	if ( ! m[ 1 ] ) {
		return body;
	}
	// AlgorithmIdentifier for rsaEncryption with NULL parameters.
	const algo = [ 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00 ];
	const version = [ 0x02, 0x01, 0x00 ];
	const octet = [ 0x04, ...derLength( body.length ) ];
	const inner = version.length + algo.length + octet.length + body.length;
	const head = [ 0x30, ...derLength( inner ), ...version, ...algo, ...octet ];
	const out = new Uint8Array( head.length + body.length );
	out.set( head, 0 );
	out.set( body, head.length );
	return out;
}
