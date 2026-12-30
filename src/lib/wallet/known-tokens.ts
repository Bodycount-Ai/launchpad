/**
 * The part of a token the client-side balance reader needs: plain data a server page can hand to
 * the client. Tax and warning tags are NOT here: the server renders those (see AccountPanel) so
 * client code never imports server types.
 */
export interface KnownToken {
  /** Lower-case 0x address. */
  address: string;
  name: string;
  symbol: string;
}
