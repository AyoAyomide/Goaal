import ObjectValidator from '../../../src/helpers/@objectValidator';
import { describe, expect, it } from "vitest";

describe('ObjectValidator Module', () => {
  it('should set validation rules correctly', () => {
    const rules = { name: 'required', age: 'required|integer' };
    const validator = new ObjectValidator(rules);

    expect(validator.expectedData).toEqual(rules);
  });

  it('should validate data correctly', () => {
    const rules = { name: 'required', age: 'required|integer' };
    const validator = new ObjectValidator(rules);

    const validData = { name: 'John', age: 30 };
    const invalidData = { name: 'John', age: 'thirty' };

    expect(validator.validate(validData)).toBe(true);
    expect(validator.response).toEqual(validData);

    expect(validator.validate(invalidData)).toBe(false);
    expect(validator.response).toEqual({ age: 'The age must be an integer.' });
  });

  it('should format error messages correctly', () => {
    const rules = { name: 'required', age: 'required|integer' };
    const validator = new ObjectValidator(rules);

    const invalidData = { name: 'John', age: 'thirty' };
    validator.validate(invalidData);

    const expectedErrors = { age: 'The age must be an integer.' };
    expect(validator.arrangeError(validator.response)).toEqual(expectedErrors);
  });

  it('should create custom validation rules correctly', () => {
    const validator = new ObjectValidator({});

    validator.createRule({ id: "isEven", errorMessage: "The value must be even", validator: (value: any) => typeof value === 'number' && value % 2 === 0 });

    const rules = { number: 'isEven' };
    validator.setRules(rules);

    const validData = { number: 2 };
    const invalidData = { number: 3 };

    expect(validator.validate(validData)).toBe(true);
    expect(validator.validate(invalidData)).toBe(false);
    expect(validator.response).toEqual({ number: 'The value must be even' });
  });
});
