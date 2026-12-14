import { Response } from 'express';
import Echo from '../../../src/helpers/@response';
import { beforeEach, describe, expect, it, vi } from "vitest";

describe('Response Module', () => {
    let res: {
        status: ReturnType<typeof vi.fn>,
        json: ReturnType<typeof vi.fn>
    };

    beforeEach(() => {
        res = {
            status: vi.fn().mockReturnThis(),
            json: vi.fn().mockReturnThis()
        };
    });

    it('should return a successful response', () => {
        Echo.Passed(res as unknown as Response, { message: 'success' });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith({
            code: 200,
            data: { message: 'success' },
            success: true
        });
    });

    it('should return an error response', () => {
        Echo.Error(res as unknown as Response, 'error');
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            code: 400,
            data: {
                message: 'unable to perform operation',
                errors: 'error'
            },
            success: false
        });
    });

    it('should return a not found response', () => {
        Echo.NotFound(res as unknown as Response, 'not found');
        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith({
            code: 404,
            data: {
                message: 'request not found',
                errors: 'not found'
            },
            success: false
        });
    });

    it('should return a server error response', () => {
        Echo.Failed(res as unknown as Response);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
            code: 500,
            data: {
                message: 'error from server',
                errors: 'try again'
            },
            success: false
        });
    });
});
