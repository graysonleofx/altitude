import { invokeEdgeFunction } from './edgeFunctions';

export function searchAirports(query) {
  return invokeEdgeFunction('airlabs-data', { action: 'airport-search', query });
}

export function searchAirlines(query) {
  return invokeEdgeFunction('airlabs-data', { action: 'airline-search', query });
}

export function searchSchedules({ originIata, destinationIata, departureDate }) {
  return invokeEdgeFunction('airlabs-data', {
    action: 'schedules',
    originIata,
    destinationIata,
    departureDate,
  });
}

export function trackFlight({ airlineCode, flightNumber, flightDate }) {
  return invokeEdgeFunction('flight-status', { airlineCode, flightNumber, flightDate });
}
