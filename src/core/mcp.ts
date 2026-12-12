// The MCP server, the same for every entry: the hosted one gives it an HTTP
// transport per request, the local one gives it stdio. It only knows the
// tools of the modules it was given.

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GoogleError } from './google.js';
import { InvalidInput, type Module } from './tool.js';

export const NAME = 'sitesignals';
export const VERSION = '0.1.0';

export interface CallLog {
	event: 'tool';
	tool: string;
	params: unknown;
	// Who called: the signed-in login when hosted, "local" over stdio.
	login: string;
	at: string;
	ms: number;
	// Google's HTTP status; 0 when the call was refused before reaching Google.
	google: number;
	ok: boolean;
	error?: string;
}

export interface McpDeps {
	modules: Module[];
	login: string;
	log: ( line: CallLog ) => void;
	now?: () => number;
}

const failure = ( message: string ): CallToolResult => ( { isError: true, content: [ { type: 'text', text: message } ] } );

// Runs one tool call and writes its log line. Never throws: a refusal or a
// Google error is a tool error the model can read, not a crash.
export async function callTool( name: string, args: Record<string, unknown>, { modules, login, log, now = Date.now }: McpDeps ): Promise<CallToolResult> {
	const started = now();
	const line = ( ok: boolean, status: number, error?: string ): void => log( {
		event: 'tool', tool: name, params: args, login, at: new Date( started ).toISOString(), ms: now() - started, google: status, ok, ...( error ? { error } : {} ),
	} );
	const module = modules.find( ( m ) => m.tools.some( ( t ) => t.name === name ) );
	const tool = module?.tools.find( ( t ) => t.name === name );
	if ( ! module || ! tool ) {
		const off = modules.map( ( m ) => m.off[ name ] ).find( Boolean );
		line( false, 0, off ? 'switched off' : 'unknown tool' );
		return failure( off ?? `Unknown tool "${ name }". Tools: ${ modules.flatMap( ( m ) => m.tools.map( ( t ) => t.name ) ).join( ', ' ) }.` );
	}
	if ( tool.write && args.confirm !== true ) {
		line( false, 0, 'not confirmed' );
		return failure( `${ name } changes something at Google and was not run. Check with the person, then call it again with confirm: true.` );
	}
	module.resetStatus();
	try {
		const answer = await tool.run( args, started );
		line( true, module.lastStatus() );
		return { content: [ { type: 'text', text: JSON.stringify( answer ) } ] };
	} catch ( e ) {
		if ( e instanceof InvalidInput ) {
			// A refused site was looked up in Google's list; a bad field never left.
			line( false, module.lastStatus(), e.message );
			return failure( `Refused. ${ e.message }` );
		}
		if ( e instanceof GoogleError ) {
			line( false, e.status, e.message );
			const hint = e.status === 403
				? ' The service account does not have this permission on the property (a Restricted user can only read).'
				: e.status === 429 ? ' That is Google\'s quota: wait before trying again.' : '';
			return failure( `${ e.message }${ hint }` );
		}
		const message = ( e as Error ).message || String( e );
		line( false, module.lastStatus(), message );
		return failure( `${ name } failed: ${ message }` );
	}
}

export function createServer( deps: McpDeps ): Server {
	const server = new Server( { name: NAME, version: VERSION }, {
		capabilities: { tools: {} },
		instructions: deps.modules.map( ( m ) => m.instructions ).join( '\n\n' ),
	} );
	server.setRequestHandler( ListToolsRequestSchema, () => ( {
		tools: deps.modules.flatMap( ( m ) => m.tools ).map( ( t ) => ( {
			name: t.name,
			description: t.description,
			inputSchema: t.inputSchema as { type: 'object' },
			annotations: { readOnlyHint: ! t.write, destructiveHint: Boolean( t.destructive ), openWorldHint: true },
		} ) ),
	} ) );
	server.setRequestHandler( CallToolRequestSchema, ( req ) => callTool( req.params.name, req.params.arguments ?? {}, deps ) );
	return server;
}
