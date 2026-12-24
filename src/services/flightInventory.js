export const inventoryMode = 'DEMO MODE — NO BOOKABLE INVENTORY';

export class InventoryUnavailableError extends Error {
  constructor() {
    super('No authorized airline inventory provider is configured. Aviation schedules are informational and cannot be booked.');
    this.name = 'InventoryUnavailableError';
  }
}

export const flightInventoryProvider = Object.freeze({
  mode: inventoryMode,
  isConfigured: false,
  async searchOffers() {
    throw new InventoryUnavailableError();
  },
  async verifyPrice() {
    throw new InventoryUnavailableError();
  },
  async getFareRules() {
    throw new InventoryUnavailableError();
  },
  async checkSeatAvailability() {
    throw new InventoryUnavailableError();
  },
  async createReservation() {
    throw new InventoryUnavailableError();
  },
  async getReservation() {
    throw new InventoryUnavailableError();
  },
  async confirmTicketIssuance() {
    throw new InventoryUnavailableError();
  },
  async cancelReservation() {
    throw new InventoryUnavailableError();
  },
});
