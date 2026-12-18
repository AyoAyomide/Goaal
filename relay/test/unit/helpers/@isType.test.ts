import { isEmptyString, isJson, isObject } from '../../../src/helpers/@isType';
import { describe, expect, it } from "vitest";

describe('isType Module', () => {
    it('should check if string is empty', () => {
        expect(isEmptyString('')).toBe(true);
        expect(isEmptyString('   ')).toBe(true);
        expect(isEmptyString('test')).toBe(false);
    });

    it('should check if string is a valid JSON', () => {
        expect(isJson('{"name":"test"}')).toBe(true);
        expect(isJson('{name:"test"}')).toBe(false);
    });

    it('should check if object is a plain object', () => {
        expect(isObject({})).toBe(true);
        expect(isObject([])).toBe(false);
        expect(isObject(() => {})).toBe(false);
    });
});
