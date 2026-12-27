import { TICKET_HEADER, sealTicket, type Ticket } from './access';

/** Copy a request for a Durable Object. Any ticket the client sent is dropped. */
export async function withTicket(
	request: Request,
	ticket: Omit<Ticket, 'exp'> | null,
	secret: string | undefined
): Promise<Request> {
	const url = new URL(request.url);
	url.searchParams.delete('admin');
	const headers = new Headers(request.headers);
	headers.delete(TICKET_HEADER);
	if (ticket && secret) headers.set(TICKET_HEADER, await sealTicket(ticket, secret));
	return new Request(url.toString(), { method: request.method, headers });
}
