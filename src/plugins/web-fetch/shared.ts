import { PublicHttpError } from '../../platform/public-http/address.ts';

/** A web_fetch failure; like the errors of the shared transport, its code is what the audit row records. */
export class WebFetchError extends PublicHttpError {}
