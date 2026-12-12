// bin/stdio.mjs as a client meets it: started as a program, spoken to over
// stdio by the MCP SDK's own client. It runs the built core (dist/core),
// which is what the npm package ships. Google is answered by
// test/fixtures/fake-google.mjs, loaded into the program before it starts.

import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath( new URL( '..', import.meta.url ) );
const BIN = join( ROOT, 'bin/stdio.mjs' );
const FAKE = join( ROOT, 'test/fixtures/fake-google.mjs' );
const TOOLS = [ 'sites', 'search_analytics', 'compare_periods', 'page_history', 'top_movers', 'inspect_url', 'sitemaps_list', 'sitemaps_get', 'sitemaps_submit', 'site_info' ];

let dir;
let keyJson;
let keyFile;
let requests;
const open = [];

beforeAll( () => {
	dir = mkdtempSync( join( tmpdir(), 'sitesignals-' ) );
	const { privateKey } = generateKeyPairSync( 'rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } } );
	keyJson = JSON.stringify( { type: 'service_account', client_email: 'reader@example.iam.gserviceaccount.com', private_key: privateKey } );
	keyFile = join( dir, 'key.json' );
	writeFileSync( keyFile, keyJson );
	requests = join( dir, 'requests.log' );
} );

afterEach( async () => {
	await Promise.all( open.splice( 0 ).map( ( client ) => client.close() ) );
	rmSync( requests, { force: true } );
} );

afterAll( () => rmSync( dir, { recursive: true, force: true } ) );

const env = ( extra ) => ( { PATH: process.env.PATH ?? '', FAKE_GOOGLE_LOG: requests, ...extra } );

// Starts the program and connects a client to it. `stderr` collects what it says to a person.
async function start( extra ) {
	const transport = new StdioClientTransport( { command: process.execPath, args: [ '--import', FAKE, BIN ], env: env( extra ), stderr: 'pipe' } );
	const stderr = [];
	transport.stderr.on( 'data', ( chunk ) => stderr.push( String( chunk ) ) );
	const client = new Client( { name: 'test', version: '1' } );
	await client.connect( transport );
	open.push( client );
	return { client, stderr: () => stderr.join( '' ) };
}

// Runs the program to its end, without a client.
const run = ( args, extra ) => spawnSync( process.execPath, [ '--import', FAKE, BIN, ...args ], { env: env( extra ), encoding: 'utf8', timeout: 20_000 } );

const sent = () => readFileSync( requests, 'utf8' ).trim().split( '\n' );

describe( 'the package', () => {
	it( 'has the stdio entry as its program, runnable as it is', () => {
		const pkg = JSON.parse( readFileSync( join( ROOT, 'package.json' ), 'utf8' ) );
		expect( pkg.name ).toBe( 'sitesignals' );
		expect( pkg.bin ).toEqual( { sitesignals: 'bin/stdio.mjs' } );
		expect( pkg.files ).toEqual( [ 'bin', 'dist/core' ] );
		expect( readFileSync( BIN, 'utf8' ).startsWith( '#!/usr/bin/env node\n' ) ).toBe( true );
		expect( () => accessSync( BIN, constants.X_OK ) ).not.toThrow();
	} );
} );

describe( 'sitesignals over stdio', () => {
	it( 'reads the key from a file path, lists the tools and answers a call', async () => {
		const { client, stderr } = await start( { GOOGLE_SERVICE_ACCOUNT_KEY: keyFile } );
		expect( client.getServerVersion() ).toMatchObject( { name: 'sitesignals', version: '0.1.0' } );
		expect( client.getInstructions() ).toMatch( /Call sites first/ );
		expect( ( await client.listTools() ).tools.map( ( t ) => t.name ) ).toEqual( TOOLS );

		const sites = await client.callTool( { name: 'sites', arguments: {} } );
		expect( JSON.parse( sites.content[ 0 ].text ).siteEntry.map( ( s ) => s.siteUrl ) ).toEqual( [ 'sc-domain:example.com', 'https://shop.example.org/' ] );

		const result = await client.callTool( { name: 'search_analytics', arguments: { siteUrl: 'https://shop.example.org/', dimensions: [ 'query' ], startDate: '2026-11-13', endDate: '2026-12-10' } } );
		expect( result.isError ).toBeFalsy();
		expect( JSON.parse( result.content[ 0 ].text ) ).toEqual( {
			rows: [ { keys: [ 'wp cron' ], clicks: 1, impressions: 9, ctr: 0.11, position: 4 } ],
			asked: { startDate: '2026-11-13', endDate: '2026-12-10', dimensions: [ 'query' ], type: 'web', rowLimit: 1000 },
		} );
		expect( sent() ).toContain( 'POST https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fshop.example.org%2F/searchAnalytics/query' );

		// One log line per call, on stderr, without the token or the key.
		const lines = stderr().trim().split( '\n' ).map( ( l ) => JSON.parse( l ) );
		expect( lines.map( ( l ) => [ l.event, l.tool, l.login, l.ok, l.google ] ) ).toEqual( [ [ 'tool', 'sites', 'local', true, 200 ], [ 'tool', 'search_analytics', 'local', true, 200 ] ] );
		expect( stderr() ).not.toMatch( /google-token|PRIVATE KEY/ );
	} );

	it( 'reads the key from the variable itself when it holds the JSON', async () => {
		const { client } = await start( { GOOGLE_SERVICE_ACCOUNT_KEY: keyJson } );
		const sites = await client.callTool( { name: 'sites', arguments: {} } );
		expect( sites.isError ).toBeFalsy();
	} );

	it( 'refuses a site the service account cannot read, and asks Google nothing about it', async () => {
		const { client } = await start( { GOOGLE_SERVICE_ACCOUNT_KEY: keyFile } );
		const result = await client.callTool( { name: 'search_analytics', arguments: { siteUrl: 'sc-domain:other.com' } } );
		expect( result.isError ).toBe( true );
		expect( result.content[ 0 ].text ).toMatch( /^Refused\. siteUrl: "sc-domain:other\.com" is not a property this service account can read.*It can read: sc-domain:example\.com, https:\/\/shop\.example\.org\/\./ );
		expect( sent() ).toEqual( [ 'POST https://oauth2.googleapis.com/token', 'GET https://www.googleapis.com/webmasters/v3/sites' ] );
	} );

	it( 'keeps sitemaps_delete off unless ALLOW_WRITES=true', async () => {
		const off = await start( { GOOGLE_SERVICE_ACCOUNT_KEY: keyFile } );
		const refused = await off.client.callTool( { name: 'sitemaps_delete', arguments: { siteUrl: 'sc-domain:example.com', feedpath: 'https://example.com/sitemap.xml', confirm: true } } );
		expect( refused.content[ 0 ].text ).toMatch( /switched off in this deployment/ );

		const on = await start( { GOOGLE_SERVICE_ACCOUNT_KEY: keyFile, ALLOW_WRITES: 'true' } );
		expect( ( await on.client.listTools() ).tools.map( ( t ) => t.name ) ).toContain( 'sitemaps_delete' );
		const done = await on.client.callTool( { name: 'sitemaps_delete', arguments: { siteUrl: 'sc-domain:example.com', feedpath: 'https://example.com/sitemap.xml', confirm: true } } );
		expect( JSON.parse( done.content[ 0 ].text ) ).toEqual( { siteUrl: 'sc-domain:example.com', deleted: 'https://example.com/sitemap.xml' } );
	} );
} );

describe( 'sitesignals started wrongly', () => {
	it.each( [
		[ 'no key', {}, /GOOGLE_SERVICE_ACCOUNT_KEY is not set/ ],
		[ 'a path that is not there', { GOOGLE_SERVICE_ACCOUNT_KEY: '/nowhere/key.json' }, /neither a JSON key nor a file that can be read \(ENOENT\)/ ],
		[ 'JSON that is not a key', { GOOGLE_SERVICE_ACCOUNT_KEY: '{"type":"service_account"}' }, /no client_email or private_key/ ],
		[ 'a module this version does not have', { GOOGLE_SERVICE_ACCOUNT_KEY: 'KEYFILE', MODULES: 'ga4' }, /MODULES: "ga4" is not a module of this version/ ],
	] )( 'stops with what to fix: %s', ( _name, extra, message ) => {
		const settings = extra.GOOGLE_SERVICE_ACCOUNT_KEY === 'KEYFILE' ? { ...extra, GOOGLE_SERVICE_ACCOUNT_KEY: keyFile } : extra;
		const result = run( [], settings );
		expect( result.status ).toBe( 1 );
		expect( result.stderr ).toMatch( message );
		expect( result.stderr.startsWith( 'sitesignals: ' ) ).toBe( true );
		// Nothing on stdout: that channel is the protocol's.
		expect( result.stdout ).toBe( '' );
	} );

	it( 'answers --version and --help without a key', () => {
		expect( run( [ '--version' ], {} ) ).toMatchObject( { status: 0, stdout: '0.1.0\n' } );
		const help = run( [ '--help' ], {} );
		expect( help.status ).toBe( 0 );
		expect( help.stdout ).toMatch( /GOOGLE_SERVICE_ACCOUNT_KEY {3}required/ );
		expect( run( [ '--nope' ], {} ) ).toMatchObject( { status: 1, stderr: 'sitesignals: unknown option --nope. See --help.\n' } );
	} );
} );
