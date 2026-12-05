import { describe, expect, it } from 'vitest';
import { generateBiomboResults } from './biombo.interfaces';

describe('generateBiomboResults', () => {
    it('genera 3 grupos de bolas numeradas del 0 al 9', () => {
        const result = generateBiomboResults({
            ballAmount: 30,
            resultCount: 30,
            ballType: 'color',
            id: 'demo',
            title: 'demo',
        });

        expect(result).toEqual(Array.from({ length: 10 }, (_, value) => [value, value, value]).flat());
    });

    it('usa resultados personalizados si los recibe', () => {
        const result = generateBiomboResults({
            ballAmount: 30,
            resultCount: 3,
            ballType: 'yellow',
            id: 'demo',
            title: 'demo',
            customResult: [0, 5, 0],
        });

        expect(result).toEqual([0, 0, 5]);
    });
});
