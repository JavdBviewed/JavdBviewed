/**
 * @file basicParityGates.test.ts
 * @description 基础数据行为门控单一入口的判定回归锁
 * @module shared/utils
 */
import { describe, expect, it } from 'vitest';
import {
    isStatusFaviconEnabled,
    isVisitRecordingDetailEnabled,
    isVisitRecordingEnabled,
} from './basicParityGates';

describe('basicParityGates', () => {
    it('存量无键 / 空 settings 一律视为开（默认开启语义）', () => {
        expect(isVisitRecordingEnabled(undefined)).toBe(true);
        expect(isVisitRecordingEnabled({})).toBe(true);
        expect(isVisitRecordingDetailEnabled({ userExperience: {} })).toBe(true);
        expect(isStatusFaviconEnabled(null)).toBe(true);
        expect(isStatusFaviconEnabled({ userExperience: { enableSuperRanking: false } })).toBe(true);
    });

    it('显式 false 才为关', () => {
        expect(isVisitRecordingEnabled({ userExperience: { enableVisitRecording: false } })).toBe(false);
        expect(isStatusFaviconEnabled({ userExperience: { enableStatusFavicon: false } })).toBe(false);
    });

    it('子开关「详情页进入即录入」随主开关压制（主关=子恒关，子独立开不复活主）', () => {
        expect(isVisitRecordingDetailEnabled({
            userExperience: { enableVisitRecording: false, enableVisitRecordingDetail: true },
        })).toBe(false);
        expect(isVisitRecordingDetailEnabled({
            userExperience: { enableVisitRecording: true, enableVisitRecordingDetail: false },
        })).toBe(false);
        expect(isVisitRecordingDetailEnabled({
            userExperience: { enableVisitRecording: true, enableVisitRecordingDetail: true },
        })).toBe(true);
    });
});
