import { invokeEdgeFunction } from './edgeFunctions';

export function startFlightCheckout(checkout) {
  return invokeEdgeFunction('flight-checkout', checkout, 25_000);
}
