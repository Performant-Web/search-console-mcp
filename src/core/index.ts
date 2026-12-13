// sitesignals core: everything both entries share. Web standard APIs only
// (fetch, Web Crypto), so it runs wherever JavaScript runs. The hosted entry
// is src/server/, the local one is bin/stdio.mjs.

import type { Fetch } from './google.js';
import { searchConsoleModule } from './search-console/index.js';
import type { Module } from './tool.js';

export { createServer, callTool, NAME, VERSION, type CallLog, type McpDeps } from './mcp.js';
export { GoogleError, googleApi, parseKey } from './google.js';
export { InvalidInput, type Module, type Tool } from './tool.js';

export interface Config {
	// The service account's JSON key, as text.
	serviceAccountKey: string;
	// Comma-separated module names. Empty means search-console.
	modules?: string;
	// "true" switches on the tools that remove things.
	allowWrites?: string | boolean;
	fetcher?: Fetch;
}

const AVAILABLE: Record<string, ( config: { serviceAccountKey: string; allowWrites: boolean; fetcher?: Fetch } ) => Module> = {
	'search-console': searchConsoleModule,
};

// The modules a deployment asked for, ready to answer. Throws, with what to
// fix, on a missing key or a module this version does not have.
export function loadModules( config: Config ): Module[] {
	if ( ! config.serviceAccountKey?.trim() ) {
		throw new Error( 'GOOGLE_SERVICE_ACCOUNT_KEY is not set: it is the JSON key file of a Google service account.' );
	}
	const names = [ ...new Set( ( config.modules || 'search-console' ).split( ',' ).map( ( n ) => n.trim() ).filter( Boolean ) ) ];
	const allowWrites = config.allowWrites === true || String( config.allowWrites ?? '' ).trim().toLowerCase() === 'true';
	return names.map( ( name ) => {
		const make = AVAILABLE[ name ];
		if ( ! make ) {
			throw new Error( `MODULES: "${ name }" is not a module of this version. It has: ${ Object.keys( AVAILABLE ).join( ', ' ) }.` );
		}
		return make( { serviceAccountKey: config.serviceAccountKey, allowWrites, fetcher: config.fetcher } );
	} );
}
