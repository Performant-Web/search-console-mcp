// The MCP endpoint. Stateless: every request gets its own server and
// transport from the official SDK and a plain JSON answer, so there is
// nothing to keep between requests and no Durable Object.

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GoogleError, type Google } from '../google';
import { InvalidInput, TOOLS, type Tool } from './tools';

export interface CallLog {
	event: 'tool';
	tool: string;
	params: unknown;
	login: string;
	at: string;
	ms: number;
	// Google's HTTP status; 0 when the call was refused before reaching Google.
	google: number;
	ok: boolean;
	error?: string;
}

export interface McpDeps {
	google: Google;
	login: string;
	log: ( line: CallLog ) => void;
	now?: () => number;
}

const failure = ( message: string ): CallToolResult => ( { isError: true, content: [ { type: 'text', text: message } ] } );

// Runs one tool call and writes its log line. Never throws: a refusal or a
// Google error is a tool error the model can read, not a crash.
export async function callTool( name: string, args: Record<string, unknown>, { google, login, log, now = Date.now }: McpDeps ): Promise<CallToolResult> {
	const started = now();
	const line = ( ok: boolean, status: number, error?: string ): void => log( {
		event: 'tool', tool: name, params: args, login, at: new Date( started ).toISOString(), ms: now() - started, google: status, ok, ...( error ? { error } : {} ),
	} );
	const tool: Tool | undefined = TOOLS.find( ( t ) => t.name === name );
	if ( ! tool ) {
		line( false, 0, 'unknown tool' );
		return failure( `Unknown tool "${ name }". Tools: ${ TOOLS.map( ( t ) => t.name ).join( ', ' ) }.` );
	}
	if ( tool.write && args.confirm !== true ) {
		line( false, 0, 'not confirmed' );
		return failure( `${ name } changes Search Console and was not run. Check with the person, then call it again with confirm: true.` );
	}
	google.lastStatus = 0;
	try {
		const answer = await tool.run( args, google, started );
		line( true, google.lastStatus );
		return { content: [ { type: 'text', text: JSON.stringify( answer ) } ] };
	} catch ( e ) {
		if ( e instanceof InvalidInput ) {
			line( false, 0, e.message );
			return failure( `Invalid request, nothing was sent to Google. ${ e.message }` );
		}
		if ( e instanceof GoogleError ) {
			line( false, e.status, e.message );
			const hint = e.status === 403
				? ' The deployment\'s service account does not have this permission on the property (a Restricted user can only read).'
				: e.status === 429 ? ' That is Google\'s quota: wait before trying again.' : '';
			return failure( `${ e.message }${ hint }` );
		}
		const message = ( e as Error ).message || String( e );
		line( false, google.lastStatus, message );
		return failure( `${ name } failed: ${ message }` );
	}
}

export async function handleMcp( request: Request, deps: McpDeps ): Promise<Response> {
	const server = new Server( { name: 'search-console', version: '0.1.0' }, {
		capabilities: { tools: {} },
		instructions: `Search Console for ${ deps.google.siteUrl }. Each tool is a Search Console API method and takes that method's own fields. Read tools run freely; sitemaps_submit and sitemaps_delete need confirm: true.`,
	} );
	server.setRequestHandler( ListToolsRequestSchema, () => ( {
		tools: TOOLS.map( ( t ) => ( {
			name: t.name,
			description: t.description,
			inputSchema: t.inputSchema as { type: 'object' },
			annotations: { readOnlyHint: ! t.write, destructiveHint: t.name === 'sitemaps_delete', openWorldHint: true },
		} ) ),
	} ) );
	server.setRequestHandler( CallToolRequestSchema, ( req ) => callTool( req.params.name, req.params.arguments ?? {}, deps ) );

	const transport = new WebStandardStreamableHTTPServerTransport( { sessionIdGenerator: undefined, enableJsonResponse: true } );
	await server.connect( transport );
	return transport.handleRequest( request );
}
