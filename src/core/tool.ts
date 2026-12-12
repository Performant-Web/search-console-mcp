// What a tool and a module are, and the small validators the tools share.

export interface Tool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	// A tool that changes something at Google. It refuses to run without
	// `confirm: true`, before anything is sent.
	write?: boolean;
	// A write that also removes something.
	destructive?: boolean;
	run( args: Record<string, unknown>, now: number ): Promise<unknown>;
}

export interface Module {
	name: string;
	// One or two sentences for the MCP client about how to use these tools.
	instructions: string;
	tools: Tool[];
	// Tools this deployment has switched off, and how to switch each on.
	off: Record<string, string>;
	// Google's HTTP status for the last call, for the log. 0 when none was made.
	lastStatus(): number;
	resetStatus(): void;
}

// A request the tool refuses before it is sent to Google.
export class InvalidInput extends Error {
	constructor( message: string ) {
		super( message );
		this.name = 'InvalidInput';
	}
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function known( args: Record<string, unknown>, fields: string[], tool: string ): void {
	for ( const key of Object.keys( args ) ) {
		if ( ! fields.includes( key ) ) {
			throw new InvalidInput( `${ key }: not a field of ${ tool }. Fields: ${ fields.join( ', ' ) }.` );
		}
	}
}

export function oneOf( value: unknown, allowed: string[], field: string ): string {
	if ( typeof value !== 'string' || ! allowed.includes( value ) ) {
		throw new InvalidInput( `${ field }: must be one of ${ allowed.join( ', ' ) }; got ${ JSON.stringify( value ) }.` );
	}
	return value;
}

export function date( value: unknown, field: string ): string {
	if ( typeof value !== 'string' || ! DATE.test( value ) || Number.isNaN( Date.parse( `${ value }T00:00:00Z` ) ) ) {
		throw new InvalidInput( `${ field }: must be a date as YYYY-MM-DD; got ${ JSON.stringify( value ) }.` );
	}
	return value;
}

export function integer( value: unknown, field: string, min: number, max: number ): number {
	if ( typeof value !== 'number' || ! Number.isInteger( value ) || value < min || value > max ) {
		throw new InvalidInput( `${ field }: must be a whole number from ${ min } to ${ max }; got ${ JSON.stringify( value ) }.` );
	}
	return value;
}

export function text( value: unknown, field: string ): string {
	if ( typeof value !== 'string' || ! value.trim() ) {
		throw new InvalidInput( `${ field }: required, a non-empty string.` );
	}
	return value;
}

export function httpUrl( value: unknown, field: string ): string {
	const url = text( value, field );
	if ( ! /^https?:\/\//i.test( url ) ) {
		throw new InvalidInput( `${ field }: must be a full URL starting with http:// or https://.` );
	}
	return url;
}

export const enumOf = ( values: string[] ): { type: 'string'; enum: string[] } => ( { type: 'string', enum: values } );
