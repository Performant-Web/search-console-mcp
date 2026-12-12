#!/usr/bin/env node
// sitesignals over stdio: the local entry, for clients that start an MCP
// server as a program (Claude Desktop, Claude Code, Cursor, Codex). The same
// core as the hosted server; the only things read here are the settings.
//
//   GOOGLE_SERVICE_ACCOUNT_KEY   the service account's JSON key, or the path of the key file
//   MODULES                      optional, default search-console
//   ALLOW_WRITES                 optional, "true" switches on sitemaps_delete
//
// stdout carries the protocol, so everything said to a person goes to stderr.

import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const HELP = `sitesignals: Google Search Console for your AI agent, over stdio.

Usage: sitesignals            start the MCP server (your client runs this)
       sitesignals --help
       sitesignals --version

Settings (environment variables):
  GOOGLE_SERVICE_ACCOUNT_KEY   required: the service account's JSON key, or the path of the key file
  MODULES                      default search-console
  ALLOW_WRITES                 "true" switches on sitemaps_delete

Add the service account's email to each Search Console property
(Settings, Users and permissions) as a Restricted user.`;

function stop( message ) {
	process.stderr.write( `sitesignals: ${ message }\n` );
	process.exit( 1 );
}

async function loadCore() {
	try {
		return await import( '../dist/core/index.js' );
	} catch ( error ) {
		if ( error.code === 'ERR_MODULE_NOT_FOUND' && String( error.message ).includes( 'dist' ) ) {
			stop( 'not built yet. In a clone of the repo, run: npm ci' );
		}
		throw error;
	}
}

// The variable holds the key itself (JSON) or the path of the key file.
async function serviceAccountKey() {
	const value = ( process.env.GOOGLE_SERVICE_ACCOUNT_KEY ?? '' ).trim();
	if ( ! value ) {
		stop( 'GOOGLE_SERVICE_ACCOUNT_KEY is not set. Set it to the path of your service account\'s JSON key file. See --help.' );
	}
	if ( value.startsWith( '{' ) ) {
		return value;
	}
	try {
		return await readFile( value, 'utf8' );
	} catch ( error ) {
		stop( `GOOGLE_SERVICE_ACCOUNT_KEY is neither a JSON key nor a file that can be read (${ error.code ?? error.message }).` );
	}
}

const flag = process.argv[ 2 ];
if ( flag === '--help' || flag === '-h' ) {
	process.stdout.write( `${ HELP }\n` );
	process.exit( 0 );
}

const core = await loadCore();
if ( flag === '--version' || flag === '-v' ) {
	process.stdout.write( `${ core.VERSION }\n` );
	process.exit( 0 );
}
if ( flag ) {
	stop( `unknown option ${ flag }. See --help.` );
}

let modules;
try {
	const key = await serviceAccountKey();
	// Checked now, so a bad key is said here and not on the first tool call.
	core.parseKey( key );
	modules = core.loadModules( { serviceAccountKey: key, modules: process.env.MODULES, allowWrites: process.env.ALLOW_WRITES } );
} catch ( error ) {
	stop( error.message );
}

const server = core.createServer( {
	modules,
	login: 'local',
	log: ( line ) => process.stderr.write( `${ JSON.stringify( line ) }\n` ),
} );
await server.connect( new StdioServerTransport() );
