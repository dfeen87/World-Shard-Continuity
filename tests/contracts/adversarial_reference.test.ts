// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.
import test from "node:test";
import { scenarios, storeFactories } from "../../sim/adversarial/scenarios.js";

for (const factory of storeFactories) {
  for (const scenario of scenarios) {
    test(`adversarial reference: ${scenario.name} (${factory.name})`, () => scenario.run(factory));
  }
}
