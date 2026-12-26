import { invokeEdgeFunction } from './edgeFunctions';

export const inventoryMode = 'Duffel TEST MODE — not real travel inventory';

export const flightInventoryProvider = Object.freeze({
  mode: inventoryMode,
  async searchOffers(search) {
    return invokeEdgeFunction('duffel-inventory', { action: 'search', ...search });
  },
  async verifyPrice(offerId) {
    return invokeEdgeFunction('duffel-inventory', { action: 'verify-offer', offerId });
  },
  async getFareRules() {
    throw new Error('Fare conditions are shown only when supplied with the Duffel offer.');
  },
  async checkSeatAvailability() {
    throw new Error('Seat availability is not exposed by the configured Duffel test offer.');
  },
  async createReservation() {
    throw new Error('Test reservation creation is not available until payment and order verification are configured.');
  },
  async getReservation() {
    throw new Error('Test reservation lookup is not configured.');
  },
  async confirmTicketIssuance() {
    throw new Error('Duffel test mode does not issue a real e-ticket.');
  },
  async cancelReservation() {
    throw new Error('Test reservation cancellation is not configured.');
  },
});
