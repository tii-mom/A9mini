import { PROTOCOL_SPECS } from './shared/contract.mjs';

export function readPrincipal(input) {
  if (!input || input.validity.badInput || !/^\d+$/.test(input.value)) return null;
  const amount = Number(input.value);
  return Number.isSafeInteger(amount)
    && amount >= PROTOCOL_SPECS.minStakeA9
    && amount <= PROTOCOL_SPECS.totalSupplyA9 ? amount : null;
}
