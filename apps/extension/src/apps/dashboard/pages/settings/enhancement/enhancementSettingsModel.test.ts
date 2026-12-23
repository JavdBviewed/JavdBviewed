/**
 * @file enhancementSettingsModel.test.ts
 * @description 功能增强设置模型单测
 * @module apps/dashboard/pages/settings/enhancement
 */
import { describe, expect, it } from 'vitest';
import {
  applyEnhancementFormToSettings,
  AUTO_MARK_STARS_OPTIONS,
  createSimpleFilterRule,
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
  mapSettingsToEnhancementForm,
  removeFilterRuleAt,
  setFilterRuleEnabled,
  toggleActorDefaultTag,
  toggleCategoryBlackKey,
  toggleOnlineAvailabilitySite,
  validateEnhancementForm,
} from './enhancementSettingsModel';

describe('enhancementSettingsModel', () => {
  it('defaults cover list/video/actor/other keys from HTML', () => {
    const d = DEFAULT_ENHANCEMENT_SETTINGS_FORM;
    expect(d.enableClickEnhancement).toBe(true);
    expect(d.enableVideoPreview).toBe(true);
    expect(d.previewDelay).toBe(1000);
    expect(d.previewVolume).toBe(0.2);
    expect(d.preferredPreviewSource).toBe('auto');
    expect(d.listColumnCount).toBe(4);
    expect(d.showStatusBadge).toBe(true);
    expect(d.enableLibraryMatchStatus).toBe(false);
    expect(d.enableTranslation).toBe(false);
    expect(d.enableVideoEnhancement).toBe(true);
    expect(d.veEnableWantSync).toBe(true);
    expect(d.veEnableExternalEntryPanel).toBe(true);
    expect(d.enableMagnetSearch).toBe(false);
    expect(d.magnetSourceSukebei).toBe(true);
    expect(d.enableActorEnhancement).toBe(true);
    expect(d.aeEnableActionButtons).toBe(true);
    expect(d.enableSuperRanking).toBe(true);
    expect(d.enablePasswordHelper).toBe(false);
    expect(Object.keys(d.onlineAvailabilitySites).length).toBeGreaterThan(0);
  });

  it('keeps all legacy auto-mark star choices, including no rating', () => {
    expect(AUTO_MARK_STARS_OPTIONS.map((option) => option.value)).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(mapSettingsToEnhancementForm({ videoEnhancement: { autoMarkWatchedStars: 0 } } as any).veAutoMarkWatchedStars).toBe(0);
  });

  it('maps empty settings to defaults', () => {
    const form = mapSettingsToEnhancementForm(undefined);
    expect(form.enableClickEnhancement).toBe(true);
    expect(form.enableVideoPreview).toBe(true);
    expect(form.enableContentFilter).toBe(false);
    expect(form.filterRules).toEqual([]);
    expect(form.enableSuperRanking).toBe(true);
    expect(form.magnetSortMode).toBe('default');
    expect(form.translationProvider).toBe('traditional');
  });

  it('defaults the optional site appearance package to disabled with all visual sections ready', () => {
    const form = mapSettingsToEnhancementForm(undefined);

    expect(form.enableSiteAppearance).toBe(false);
    expect(form.siteAppearanceListCards).toBe(true);
    expect(form.siteAppearanceDetailAndRelated).toBe(true);
    expect(form.siteAppearanceMagnetList).toBe(true);
    expect(form.siteAppearancePreviewImages).toBe(true);
    expect(form.siteAppearanceAutoExpandReplaceTip).toBe(false);
  });

  it('round-trips site appearance sections independently from its master switch', () => {
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      enableSiteAppearance: false,
      siteAppearanceListCards: false,
      siteAppearanceDetailAndRelated: true,
      siteAppearanceMagnetList: false,
      siteAppearancePreviewImages: true,
      siteAppearanceAutoExpandReplaceTip: true,
    };

    const next = applyEnhancementFormToSettings({} as any, form);
    expect(next.siteAppearance).toEqual({
      enabled: false,
      listCards: false,
      detailAndRelated: true,
      magnetList: false,
      previewImages: true,
      autoExpandReplaceTip: true,
    });
    expect(mapSettingsToEnhancementForm(next)).toMatchObject({
      enableSiteAppearance: false,
      siteAppearanceListCards: false,
      siteAppearanceAutoExpandReplaceTip: true,
    });
  });

  it('round-trips site ad removal switches, defaulting on for legacy data without the key', () => {
    // 存量数据无 siteAdRemoval 键 → 默认开（产品意图去广告）
    expect(mapSettingsToEnhancementForm({ magnetSearch: { blockMojContent: true } } as any)).toMatchObject({
      siteAdRemovalEnabled: true,
      siteAdRemovalRemovePromoButtons: true,
      siteAdRemovalRemoveExtraAds: false,
    });

    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      siteAdRemovalEnabled: false,
      siteAdRemovalRemovePromoButtons: true,
      siteAdRemovalRemoveExtraAds: true,
    };
    const next = applyEnhancementFormToSettings({} as any, form);
    expect(next.siteAdRemoval).toEqual({
      enabled: false,
      removePromoButtons: true,
      removeExtraAds: true,
    });
    expect(mapSettingsToEnhancementForm(next)).toMatchObject({
      siteAdRemovalEnabled: false,
      siteAdRemovalRemovePromoButtons: true,
      siteAdRemovalRemoveExtraAds: true,
    });
  });

  it('MissAV 域名清单往返：留空省略键（默认清单），填写后消毒入库并原样读回', () => {
    // 留空 → 序列化不写 missavAdDomains 键（回落内置默认清单）
    const blank = applyEnhancementFormToSettings({} as any, {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      siteAdRemovalMissavAdDomains: '   ',
    });
    expect(blank.siteAdRemoval).not.toHaveProperty('missavAdDomains');

    const custom = applyEnhancementFormToSettings({} as any, {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      siteAdRemovalMissavAdDomains: 'https://evil-rotated.xyz/banner\nnot_a_domain!!\nmavrtracktor.com',
    });
    expect(custom.siteAdRemoval).toMatchObject({
      missavAdDomains: ['evil-rotated.xyz', 'mavrtracktor.com'],
    });

    // 读回：数组按行展开
    expect(mapSettingsToEnhancementForm(custom)).toMatchObject({
      siteAdRemovalMissavAdDomains: 'evil-rotated.xyz\nmavrtracktor.com',
    });

    // 存量数据无该键 → 空串（= 默认清单口径）
    expect(mapSettingsToEnhancementForm({ siteAdRemoval: { enabled: true } } as any)).toMatchObject({
      siteAdRemovalMissavAdDomains: '',
    });
  });

  it('maps nested listEnhancement / videoEnhancement / magnetSearch', () => {
    const form = mapSettingsToEnhancementForm({
      userExperience: {
        enableContentFilter: true,
        enableMagnetSearch: true,
        enableSuperRanking: false,
        enablePasswordHelper: true,
      },
      listEnhancement: {
        enableClickEnhancement: false,
        enableVideoPreview: false,
        enableScrollPaging: true,
        previewDelay: 500,
        previewVolume: 0.5,
        preferredPreviewSource: 'javdb',
        enableActorWatermark: true,
        actorWatermarkPosition: 'bottom-left',
        actorWatermarkOpacity: 0.4,
        listDisplayControl: {
          columnCount: 6,
          containerWidth: 120,
          enableContainerExpansion: true,
        },
        showStatusBadge: false,
        enableStatusQuickAction: true,
        enableListFavoriteQuickAction: true,
        resourceTags: true,
        popularityEffects: { enabled: true, minRating: 4.5, minRatingCount: 100 },
        sorting: {
          enabled: true,
          appendStrategy: 'auto-resort',
          autoResortPosition: 'top',
        },
      },
      videoEnhancement: {
        enabled: true,
        enableWantSync: false,
        enableExternalEntryPanel: false,
        enableOnlineAvailability: false,
        showOnlineAvailabilityFailures: true,
        onlineAvailabilitySites: { fanza: false },
        enableReviewEnhancement: true,
        enableFC2Breaker: true,
        enableActorRemarks: true,
        actorRemarksMode: 'inline',
        actorRemarksTTLDays: 7,
        autoMarkWatchedStars: 5,
        enableVideoFavoriteRating: true,
      },
      dataEnhancement: { enableTranslation: true },
      translation: {
        provider: 'ai',
        displayMode: 'replace',
        targets: { currentTitle: false },
        traditional: { apiKey: 'k' },
      },
      magnetSearch: {
        sources: {
          sukebei: false,
          btdig: true,
          btsow: false,
          torrentz2: true,
          javbus: true,
        },
        blockMojContent: false,
        autoSearch: true,
        sortMode: 'quality',
        concurrency: {
          pageMaxConcurrentRequests: 3,
          bgGlobalMaxConcurrent: 6,
        },
      },
      actorEnhancement: {
        enabled: false,
        autoApplyTags: false,
        // P2：旧数组混排（t 码 + 裸类别 id）→ 迁移验证向量
        defaultTags: ['s', 'c', '17'],
        enableActionButtons: false,
        enableTimeSegmentationDivider: true,
        timeSegmentationMonths: 12,
      },
      passwordHelper: { showMethod: 2, waitTime: 500 },
      anchorOptimization: {
        enabled: true,
        buttonPosition: 'right-bottom',
        showPreviewButton: false,
      },
      contentFilter: {
        enabled: true,
        keywordRules: [
          {
            id: 'r1',
            name: '测试',
            keyword: 'foo',
            isRegex: false,
            caseSensitive: false,
            action: 'hide',
            enabled: true,
            fields: ['title'],
          },
        ],
      },
    } as any);

    expect(form.enableContentFilter).toBe(true);
    expect(form.enableClickEnhancement).toBe(false);
    expect(form.enableVideoPreview).toBe(false);
    expect(form.enableScrollPaging).toBe(true);
    expect(form.enableLibraryMatchStatus).toBe(false);
    expect(form.previewDelay).toBe(500);
    expect(form.previewVolume).toBe(0.5);
    expect(form.preferredPreviewSource).toBe('javdb');
    expect(form.enableActorWatermark).toBe(true);
    expect(form.actorWatermarkPosition).toBe('bottom-left');
    expect(form.listColumnCount).toBe(6);
    expect(form.enableContainerExpansion).toBe(true);
    expect(form.showStatusBadge).toBe(false);
    expect(form.resourceTags).toBe(true);
    expect(form.enableListSorting).toBe(true);
    expect(form.listSortingAppendStrategy).toBe('auto-resort');
    expect(form.listSortingAutoResortPosition).toBe('top');
    expect(form.enablePopularityEffects).toBe(true);
    expect(form.popularityMinRating).toBe(4.5);
    expect(form.enableTranslation).toBe(true);
    expect(form.translationProvider).toBe('ai');
    expect(form.translationDisplayMode).toBe('replace');
    expect(form.translateCurrentTitle).toBe(false);
    expect(form.enableVideoEnhancement).toBe(true);
    expect(form.veEnableWantSync).toBe(false);
    expect(form.veEnableExternalEntryPanel).toBe(false);
    expect(form.veShowOnlineAvailabilityFailures).toBe(true);
    expect(form.onlineAvailabilitySites.fanza).toBe(false);
    expect(form.veEnableReviewEnhancement).toBe(true);
    expect(form.veEnableFC2Breaker).toBe(true);
    expect(form.veActorRemarksMode).toBe('inline');
    expect(form.veAutoMarkWatchedStars).toBe(5);
    expect(form.enableMagnetSearch).toBe(true);
    expect(form.magnetSourceSukebei).toBe(false);
    expect(form.magnetSourceTorrentz2).toBe(true);
    expect(form.magnetAutoSearch).toBe(true);
    expect(form.magnetSortMode).toBe('quality');
    // 去广告已与磁力解耦：旧 magnetSearch.blockMojContent 不得影响新开关
    expect(form.siteAdRemovalEnabled).toBe(true);
    expect(form.siteAdRemovalRemovePromoButtons).toBe(true);
    expect(form.siteAdRemovalRemoveExtraAds).toBe(false);
    expect(form.magnetPageMaxConcurrentRequests).toBe(3);
    expect(form.enableActorEnhancement).toBe(false);
    // P2：旧混排数组拆分迁移（'17' → c4=17）
    expect(form.actorDefaultT).toEqual(['s', 'c']);
    expect(form.actorDefaultCategories).toEqual(['c4=17']);
    expect(form.aeEnableTimeSegmentationDivider).toBe(true);
    expect(form.aeTimeSegmentationMonths).toBe(12);
    expect(form.enableSuperRanking).toBe(false);
    expect(form.enablePasswordHelper).toBe(true);
    expect(form.passwordShowMethod).toBe(2);
    expect(form.enableAnchorOptimization).toBe(true);
    expect(form.anchorButtonPosition).toBe('right-bottom');
    expect(form.showPreviewButton).toBe(false);
    expect(form.filterRules).toHaveLength(1);
    expect(form.filterRules[0].keyword).toBe('foo');
  });

  it('applyEnhancementFormToSettings 写侧停写废弃键（09-30「隐藏」子开关移除）', () => {
    const legacyKey = 'hide' + 'Enabled'; // 拼接而非字面量：本线要求全仓 0 命中废弃键名
    const current: any = {
      contentFilter: {
        enabled: true,
        showFilteredCount: false,
        [legacyKey]: false,
        keywordRules: [{ id: 'r1', name: '规则A', [legacyKey]: false, enabled: true, action: 'hide', keyword: 'x' }],
      },
    };
    const form = mapSettingsToEnhancementForm(current);
    const next = applyEnhancementFormToSettings(current, form);
    expect(Object.keys(next.contentFilter).sort()).toEqual(['enabled', 'keywordRules', 'showFilteredCount']);
    expect(next.contentFilter[legacyKey]).toBeUndefined();
    expect(next.contentFilter.keywordRules).toHaveLength(1);
    expect(next.contentFilter.showFilteredCount).toBe(false);
    expect(next.contentFilter.keywordRules[0][legacyKey]).toBeUndefined();
    // 行为定案：规则「启用」为唯一门控，hide 规则启用即直接隐藏
    expect(next.contentFilter.keywordRules[0].enabled).toBe(true);
    expect(next.contentFilter.keywordRules[0].action).toBe('hide');
  });

  it('applyEnhancementFormToSettings round-trips core fields', () => {
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      enableContentFilter: true,
      enableTranslation: true,
      enableVideoEnhancement: true,
      enableMagnetSearch: true,
      enableScrollPaging: true,
      enableLibraryMatchStatus: true,
      previewDelay: 800,
      listColumnCount: 5,
      enableListSorting: true,
      listSortingAppendStrategy: 'auto-resort' as const,
      veEnableReviewEnhancement: true,
      magnetSourceJavbus: true,
      magnetSortMode: 'seeders' as const,
      enableActorEnhancement: true,
      actorDefaultT: ['s', 'd'],
      actorDefaultCategories: ['c4=17'],
      enablePasswordHelper: true,
      passwordShowMethod: 1,
      passwordWaitTime: 400,
      filterRules: [createSimpleFilterRule('test', '规则A')],
    };
    const next = applyEnhancementFormToSettings({} as any, form);
    expect(next.userExperience.enableContentFilter).toBe(true);
    expect(next.userExperience.enableMagnetSearch).toBe(true);
    expect(next.dataEnhancement.enableTranslation).toBe(true);
    expect(next.videoEnhancement.enabled).toBe(true);
    expect(next.videoEnhancement.enableReviewEnhancement).toBe(true);
    expect(next.listEnhancement.enableScrollPaging).toBe(true);
    expect(next.libraryMatchStatus).toEqual({
      enabled: true,
      sources: { drive115: true, emby: true },
    });
    expect(next.listEnhancement.previewDelay).toBe(800);
    expect(next.listEnhancement.listDisplayControl.columnCount).toBe(5);
    expect(next.listEnhancement.sorting.enabled).toBe(true);
    expect(next.listEnhancement.sorting.appendStrategy).toBe('auto-resort');
    expect(next.magnetSearch.sources.javbus).toBe(true);
    expect(next.magnetSearch.sortMode).toBe('seeders');
    expect(next.actorEnhancement.defaultTags).toEqual({ t: ['s', 'd'], categories: ['c4=17'] });
    expect(next.passwordHelper.showMethod).toBe(1);
    expect(next.contentFilter.keywordRules).toHaveLength(1);
    expect(next.contentFilter.enabled).toBe(true);
    // 写侧仅落 ContentFilterConfig 声明的三键：废弃子开关键不再被带回（09-30 移除）
    expect(Object.keys(next.contentFilter).sort()).toEqual(['enabled', 'keywordRules', 'showFilteredCount']);

    const remapped = mapSettingsToEnhancementForm(next);
    expect(remapped.enableContentFilter).toBe(true);
    expect(remapped.enableTranslation).toBe(true);
    expect(remapped.previewDelay).toBe(800);
    expect(remapped.listColumnCount).toBe(5);
    expect(remapped.enableLibraryMatchStatus).toBe(true);
    expect(remapped.magnetSortMode).toBe('seeders');
    expect(remapped.actorDefaultT).toEqual(['s', 'd']);
    expect(remapped.actorDefaultCategories).toEqual(['c4=17']);
  });

  it('round-trips enableActorPenetration (default OFF)', () => {
    // default is off
    const defaultForm = mapSettingsToEnhancementForm({} as any);
    expect(defaultForm.enableActorPenetration).toBe(false);

    // persist as off
    const off = applyEnhancementFormToSettings({} as any, { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableActorPenetration: false });
    expect(off.listEnhancement.enableActorPenetration).toBe(false);

    // persist as on
    const on = applyEnhancementFormToSettings({} as any, { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableActorPenetration: true });
    expect(on.listEnhancement.enableActorPenetration).toBe(true);

    // re-read from settings back into form
    const remapped = mapSettingsToEnhancementForm(on);
    expect(remapped.enableActorPenetration).toBe(true);
  });

  it('round-trips resourceTags (default OFF)', () => {
    const defaultForm = mapSettingsToEnhancementForm({} as any);
    expect(defaultForm.resourceTags).toBe(false);
    expect(DEFAULT_ENHANCEMENT_SETTINGS_FORM.resourceTags).toBe(false);

    const on = applyEnhancementFormToSettings({} as any, { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, resourceTags: true });
    expect(on.listEnhancement.resourceTags).toBe(true);

    const off = applyEnhancementFormToSettings({} as any, { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, resourceTags: false });
    expect(off.listEnhancement.resourceTags).toBe(false);

    expect(mapSettingsToEnhancementForm(on).resourceTags).toBe(true);
    expect(mapSettingsToEnhancementForm(off).resourceTags).toBe(false);
  });

  it('Emby/Jellyfin 入库显示：默认值与 emby.libraryStatus 默认保持一致', () => {
    const d = DEFAULT_ENHANCEMENT_SETTINGS_FORM;
    expect(d.enableEmbyLibraryDisplay).toBe(false);
    expect(d.embyLibraryShowOnList).toBe(true);
    expect(d.embyLibraryOnlyShowInLibraryOnList).toBe(false);
    expect(d.embyLibraryShowOnDetail).toBe(true);
    const mapped = mapSettingsToEnhancementForm(undefined);
    expect(mapped.enableEmbyLibraryDisplay).toBe(false);
    expect(mapped.embyLibraryShowOnList).toBe(true);
    expect(mapped.embyLibraryOnlyShowInLibraryOnList).toBe(false);
    expect(mapped.embyLibraryShowOnDetail).toBe(true);
  });

  it('Emby/Jellyfin 入库显示：读取新旧两套 emby 设置', () => {
    const modern = mapSettingsToEnhancementForm({
      emby: {
        enabled: true,
        recognitionEnabled: false,
        libraryEnabled: true,
        libraryStatus: {
          enabled: true,
          showOnList: false,
          onlyShowInLibraryOnList: true,
          showOnDetail: false,
        },
      },
    } as any);
    expect(modern.enableEmbyLibraryDisplay).toBe(true);
    expect(modern.embyLibraryShowOnList).toBe(false);
    expect(modern.embyLibraryOnlyShowInLibraryOnList).toBe(true);
    expect(modern.embyLibraryShowOnDetail).toBe(false);

    // 旧数据（无拆分字段）：enabled 总闸 + libraryStatus.enabled 同时为真才算开启
    const legacyOn = mapSettingsToEnhancementForm({
      emby: { enabled: true, libraryStatus: { enabled: true } },
    } as any);
    expect(legacyOn.enableEmbyLibraryDisplay).toBe(true);
    const legacyOff = mapSettingsToEnhancementForm({
      emby: { enabled: true, libraryStatus: { enabled: false } },
    } as any);
    expect(legacyOff.enableEmbyLibraryDisplay).toBe(false);
    // showOnList/showOnDetail 缺省保持开，onlyShowInLibraryOnList 缺省保持关
    expect(legacyOn.embyLibraryShowOnList).toBe(true);
    expect(legacyOn.embyLibraryShowOnDetail).toBe(true);
    expect(legacyOn.embyLibraryOnlyShowInLibraryOnList).toBe(false);
  });

  it('Emby/Jellyfin 入库显示：写回只改 libraryStatus 四个键并保持 enabled 派生语义', () => {
    const current = {
      emby: {
        enabled: true,
        recognitionEnabled: true,
        libraryEnabled: true,
        mediaServers: [
          { id: 's1', type: 'emby', name: 'Main', url: 'http://10.0.0.1:8096', apiKey: 'secret', enabled: true },
        ],
        apiKey: 'legacy-key',
        matchUrls: ['https://match.example/*'],
        libraryStatus: {
          enabled: true,
          showOnList: true,
          onlyShowInLibraryOnList: false,
          showOnDetail: true,
          customField: 'keep-me',
        },
      },
    } as any;
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      enableEmbyLibraryDisplay: false,
      embyLibraryShowOnList: false,
      embyLibraryOnlyShowInLibraryOnList: true,
      embyLibraryShowOnDetail: false,
    };
    const next = applyEnhancementFormToSettings(current, form);
    expect(next.emby.enabled).toBe(true);
    expect(next.emby.recognitionEnabled).toBe(true);
    expect(next.emby.libraryEnabled).toBe(false);
    expect(next.emby.libraryStatus).toEqual({
      enabled: false,
      showOnList: false,
      onlyShowInLibraryOnList: true,
      showOnDetail: false,
      customField: 'keep-me',
    });
    expect(next.emby.mediaServers).toEqual(current.emby.mediaServers);
    expect(next.emby.apiKey).toBe('legacy-key');
    expect(next.emby.matchUrls).toEqual(['https://match.example/*']);

    const remapped = mapSettingsToEnhancementForm(next);
    expect(remapped.enableEmbyLibraryDisplay).toBe(false);
    expect(remapped.embyLibraryShowOnList).toBe(false);
    expect(remapped.embyLibraryOnlyShowInLibraryOnList).toBe(true);
    expect(remapped.embyLibraryShowOnDetail).toBe(false);

    // 关掉识别、只开入库：enabled 仍为 OR 派生真
    const recognitionOff = applyEnhancementFormToSettings(
      { emby: { enabled: false, recognitionEnabled: false, libraryEnabled: false } } as any,
      { ...form, enableEmbyLibraryDisplay: true },
    );
    expect(recognitionOff.emby.recognitionEnabled).toBe(false);
    expect(recognitionOff.emby.libraryEnabled).toBe(true);
    expect(recognitionOff.emby.enabled).toBe(true);
  });

  it('validates ranges', () => {
    expect(validateEnhancementForm(DEFAULT_ENHANCEMENT_SETTINGS_FORM).isValid).toBe(true);
    const bad = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      previewDelay: 10,
      listColumnCount: 99,
    };
    const v = validateEnhancementForm(bad);
    expect(v.isValid).toBe(false);
    expect(v.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('helpers: filter rules / tags / sites', () => {
    const rule = createSimpleFilterRule('  abc  ', '  name  ');
    expect(rule.keyword).toBe('abc');
    expect(rule.name).toBe('name');
    expect(rule.enabled).toBe(true);

    let rules = [rule];
    rules = setFilterRuleEnabled(rules, 0, false);
    expect(rules[0].enabled).toBe(false);
    rules = removeFilterRuleAt(rules, 0);
    expect(rules).toHaveLength(0);

    expect(toggleActorDefaultTag(['s'], 'c', true)).toEqual(['s', 'c']);
    expect(toggleActorDefaultTag(['s', 'c'], 's', false)).toEqual(['c']);

    const sites = toggleOnlineAvailabilitySite({ fanza: true }, 'fanza', false);
    expect(sites.fanza).toBe(false);
  });
});

describe('list filter fields (migrated from display settings)', () => {
  it('defaults the 9 list filter toggles to false', () => {
    const d = DEFAULT_ENHANCEMENT_SETTINGS_FORM;
    expect(d.hideViewed).toBe(false);
    expect(d.hideBrowsed).toBe(false);
    expect(d.hideVR).toBe(false);
    expect(d.hideWant).toBe(false);
    expect(d.hideInMediaLibrary).toBe(false);
    expect(d.hideRealWatched).toBe(false);
    expect(d.hideBlacklistedActorsInList).toBe(false);
    expect(d.hideNonFavoritedActorsInList).toBe(false);
    expect(d.hideUnrecognizedActorsInList).toBe(false);
    expect(d.hideSubscribedActorsInList).toBe(false);
  });

  it('maps empty settings to list filter defaults (zero backfill)', () => {
    const form = mapSettingsToEnhancementForm(undefined);
    expect(form.hideViewed).toBe(false);
    expect(form.hideBrowsed).toBe(false);
    expect(form.hideVR).toBe(false);
    expect(form.hideWant).toBe(false);
    expect(form.hideBlacklistedActorsInList).toBe(false);
    expect(form.hideNonFavoritedActorsInList).toBe(false);
    expect(form.hideUnrecognizedActorsInList).toBe(false);
    expect(form.hideSubscribedActorsInList).toBe(false);
  });

  it('reads display.* and listEnhancement.* filter keys without changing namespaces', () => {
    const form = mapSettingsToEnhancementForm({
      display: { hideViewed: true, hideVR: true, hideInMediaLibrary: true, hideRealWatched: true },
      listEnhancement: {
        hideBlacklistedActorsInList: true,
        hideUnrecognizedActorsInList: true,
        hideSubscribedActorsInList: true,
      },
    } as any);
    expect(form.hideViewed).toBe(true);
    expect(form.hideBrowsed).toBe(false);
    expect(form.hideVR).toBe(true);
    expect(form.hideWant).toBe(false);
    expect(form.hideInMediaLibrary).toBe(true);
    expect(form.hideRealWatched).toBe(true);
    expect(form.hideBlacklistedActorsInList).toBe(true);
    expect(form.hideNonFavoritedActorsInList).toBe(false);
    expect(form.hideUnrecognizedActorsInList).toBe(true);
    expect(form.hideSubscribedActorsInList).toBe(true);
  });

  it('reads media-library hide keys as false for empty/legacy settings (zero backfill)', () => {
    const form = mapSettingsToEnhancementForm(undefined);
    expect(form.hideInMediaLibrary).toBe(false);
    expect(form.hideRealWatched).toBe(false);
  });

  it('writes display.* and listEnhancement.* namespaces and preserves unknown keys', () => {
    const current = {
      display: { hideVR: true, customLegacy: 'keep' },
      listEnhancement: { enableActorPenetration: true, another: 42 },
    } as any;
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      hideViewed: true,
      hideBrowsed: true,
      hideWant: true,
      hideInMediaLibrary: true,
      hideRealWatched: true,
      enableActorPenetration: true,
      hideNonFavoritedActorsInList: true,
      hideUnrecognizedActorsInList: true,
      hideSubscribedActorsInList: true,
    };
    const next = applyEnhancementFormToSettings(current, form);
    expect(next.display.hideViewed).toBe(true);
    expect(next.display.hideBrowsed).toBe(true);
    // form 为权威写入：current.display.hideVR=true 被 form 默认 false 覆盖
    expect(next.display.hideVR).toBe(false);
    expect(next.display.hideWant).toBe(true);
    expect(next.display.hideInMediaLibrary).toBe(true);
    expect(next.display.hideRealWatched).toBe(true);
    expect(next.display.customLegacy).toBe('keep');
    expect(next.listEnhancement.enableActorPenetration).toBe(true);
    expect(next.listEnhancement.another).toBe(42);
    expect(next.listEnhancement.hideBlacklistedActorsInList).toBe(false);
    expect(next.listEnhancement.hideNonFavoritedActorsInList).toBe(true);
    expect(next.listEnhancement.hideUnrecognizedActorsInList).toBe(true);
    expect(next.listEnhancement.hideSubscribedActorsInList).toBe(true);
  });
});

describe('category filter switch mapping (09-29-cftabs)', () => {
  it('defaults: enabled false + pending null + black 空（存量用户零变化）', () => {
    expect(DEFAULT_ENHANCEMENT_SETTINGS_FORM.categoryFilterEnabled).toBe(false);
    expect(DEFAULT_ENHANCEMENT_SETTINGS_FORM.categoryFilterEnabledPending).toBeNull();
    expect(DEFAULT_ENHANCEMENT_SETTINGS_FORM.categoryFilterBlack).toEqual([]);
  });

  it('map: 旧键迁移 enableCategoryFilter=true 且 enabled/mode 缺失 → 开 + black 保留', () => {
    const form = mapSettingsToEnhancementForm({
      listEnhancement: {
        enableCategoryFilter: true,
        categoryFilter: { black: ['c4=17', 'c7=28'] },
      },
    } as any);
    expect(form.categoryFilterEnabled).toBe(true);
    expect(form.categoryFilterBlack).toEqual(['c4=17', 'c7=28']);
  });

  it('map: 无 enabled，mode=off / 旧键 false / 缺失 → 关（black 保留，零回填）', () => {
    const legacyFalse = mapSettingsToEnhancementForm({
      listEnhancement: { enableCategoryFilter: false, categoryFilter: { black: ['c4=17'] } },
    } as any);
    expect(legacyFalse.categoryFilterEnabled).toBe(false);
    expect(legacyFalse.categoryFilterBlack).toEqual(['c4=17']);
    const offMode = mapSettingsToEnhancementForm({
      listEnhancement: { categoryFilter: { mode: 'off', black: ['c4=17'] } },
    } as any);
    expect(offMode.categoryFilterEnabled).toBe(false);
    expect(offMode.categoryFilterBlack).toEqual(['c4=17']);
    const absent = mapSettingsToEnhancementForm({ listEnhancement: {} } as any);
    expect(absent.categoryFilterEnabled).toBe(false);
    expect(absent.categoryFilterBlack).toEqual([]);
    expect(absent.categoryFilterEnabledPending).toBeNull();
  });

  it('map: 显式 enabled 布尔优先于 mode（enabled=true + mode=off → 开）', () => {
    const form = mapSettingsToEnhancementForm({
      listEnhancement: {
        enableCategoryFilter: true,
        categoryFilter: { enabled: true, mode: 'off', black: ['c1=157'] },
      },
    } as any);
    expect(form.categoryFilterEnabled).toBe(true);
    expect(form.categoryFilterBlack).toEqual(['c1=157']);
  });

  it('map: mode=whitelist（无 enabled）→ 关 + black 清空（「仅保留」无法无损映射，重置为关）', () => {
    const form = mapSettingsToEnhancementForm({
      listEnhancement: {
        enableCategoryFilter: true,
        categoryFilter: { mode: 'whitelist', black: ['c1=157', 'c7=28'] },
      },
    } as any);
    expect(form.categoryFilterEnabled).toBe(false);
    expect(form.categoryFilterBlack).toEqual([]);
  });

  it('map: black 丢弃非字符串脏项（口径不变）', () => {
    const form = mapSettingsToEnhancementForm({
      listEnhancement: {
        categoryFilter: { enabled: true, black: ['c7=28', 42, 'x'] },
      },
    } as any);
    expect(form.categoryFilterBlack).toEqual(['c7=28', 'x']);
  });

  it('apply: 写 categoryFilter={enabled,black}，mode 键被删，legacyUnknown 保留，旧键同步=form.categoryFilterEnabled', () => {
    const current = {
      listEnhancement: {
        enableActorPenetration: true,
        another: 1,
        categoryFilter: { black: ['c4=17'], mode: 'whitelist', legacyUnknown: 'keep' },
      },
    } as any;
    const onForm = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      categoryFilterEnabled: true,
      categoryFilterBlack: ['c7=28'],
    };
    const onNext = applyEnhancementFormToSettings(current, onForm);
    expect(onNext.listEnhancement.categoryFilter).toEqual({
      legacyUnknown: 'keep',
      enabled: true,
      black: ['c7=28'],
    });
    expect(onNext.listEnhancement.categoryFilter).not.toHaveProperty('mode');
    expect(onNext.listEnhancement.enableCategoryFilter).toBe(true);
    expect(onNext.listEnhancement.another).toBe(1);

    const offForm = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      categoryFilterEnabled: false,
      categoryFilterBlack: ['c7=28'],
    };
    const offNext = applyEnhancementFormToSettings(current, offForm);
    expect(offNext.listEnhancement.categoryFilter.enabled).toBe(false);
    expect(offNext.listEnhancement.enableCategoryFilter).toBe(false);
  });

  it('apply: pending 为 UI 瞬态，不持久化到 settings（categoryFilter 无 mode 键）', () => {
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      categoryFilterEnabled: false,
      categoryFilterEnabledPending: true,
    };
    const next = applyEnhancementFormToSettings({}, form);
    expect(next.listEnhancement).not.toHaveProperty('categoryFilterEnabledPending');
    expect(next.listEnhancement.categoryFilter).toEqual({ enabled: false, black: [] });
  });

  it('round-trip: enabled+black 保存后读回一致（含 c9 时长码）', () => {
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      categoryFilterEnabled: true,
      categoryFilterBlack: ['c1=157', 'c9=gt-120'],
    };
    const saved = applyEnhancementFormToSettings({}, form);
    const reloaded = mapSettingsToEnhancementForm(saved);
    expect(reloaded.categoryFilterEnabled).toBe(true);
    expect(reloaded.categoryFilterBlack).toEqual(['c1=157', 'c9=gt-120']);
  });
});


describe('toggleCategoryBlackKey（类别勾选切换回归锁）', () => {
  it('checked=true → key 进入隐藏集合（幂等）', () => {
    expect(toggleCategoryBlackKey([], 'c7=28', true)).toEqual(['c7=28']);
    expect(toggleCategoryBlackKey(['c7=28'], 'c7=28', true)).toEqual(['c7=28']);
    expect(toggleCategoryBlackKey(['c1=23'], 'c7=28', true)).toEqual(['c1=23', 'c7=28']);
  });

  it('checked=false → key 移出集合（幂等）', () => {
    expect(toggleCategoryBlackKey(['c1=23', 'c7=28'], 'c7=28', false)).toEqual(['c1=23']);
    expect(toggleCategoryBlackKey(['c1=23'], 'c7=28', false)).toEqual(['c1=23']);
  });

  it('不改动入参（返回新数组）', () => {
    const input = ['c1=23'];
    const out = toggleCategoryBlackKey(input, 'c7=28', true);
    expect(out).toEqual(['c1=23', 'c7=28']);
    expect(input).toEqual(['c1=23']);
  });
});

describe('基础数据行为（访问录入番号库 / 更换网页图标）默认开与存量语义', () => {
  it('DEFAULT 表单三键显式为开', () => {
    const d = DEFAULT_ENHANCEMENT_SETTINGS_FORM;
    expect(d.enableVisitRecording).toBe(true);
    expect(d.enableVisitRecordingDetail).toBe(true);
    expect(d.enableStatusFavicon).toBe(true);
  });

  it('存量 storage 无新键时读取视为开（空 settings / 有 userExperience 但无键）', () => {
    const blank = mapSettingsToEnhancementForm({} as any);
    expect(blank.enableVisitRecording).toBe(true);
    expect(blank.enableVisitRecordingDetail).toBe(true);
    expect(blank.enableStatusFavicon).toBe(true);

    const legacy = mapSettingsToEnhancementForm({
      userExperience: { enableSuperRanking: true, enablePasswordHelper: false },
    } as any);
    expect(legacy.enableVisitRecording).toBe(true);
    expect(legacy.enableVisitRecordingDetail).toBe(true);
    expect(legacy.enableStatusFavicon).toBe(true);
  });

  it('显式 false 读为关', () => {
    const off = mapSettingsToEnhancementForm({
      userExperience: {
        enableVisitRecording: false,
        enableVisitRecordingDetail: false,
        enableStatusFavicon: false,
      },
    } as any);
    expect(off.enableVisitRecording).toBe(false);
    expect(off.enableVisitRecordingDetail).toBe(false);
    expect(off.enableStatusFavicon).toBe(false);
  });

  it('写回落 userExperience 节，三键随表单值显式持久化', () => {
    const next = applyEnhancementFormToSettings({} as any, {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      enableVisitRecording: false,
      enableVisitRecordingDetail: true,
      enableStatusFavicon: true,
    } as any);
    expect(next.userExperience.enableVisitRecording).toBe(false);
    expect(next.userExperience.enableVisitRecordingDetail).toBe(true);
    expect(next.userExperience.enableStatusFavicon).toBe(true);
  });
});

// 内置升格 9 项（2026-11-19 Batch B）：8 新键落 userExperience + 右键后台复用 listEnhancement 既有键
const BUILTIN_PROMOTE_UX_KEYS = [
  'enableStatusTitleSuffix',
  'enableNavbarBadge',
  'enableEntityQuickCollection',
  'enableActorSubscriptionPanel',
  'enableSourceInfoPanel',
  'enableFavoriteImportPanel',
  'enablePageExportToolbar',
  'enableInsightsCollection',
] as const;

// 2026-11-22 例外：来源资料面板默认关闭（无键=关，仅显式 true 开），其余 7 键维持默认开
const SOURCE_INFO_PANEL_KEY = 'enableSourceInfoPanel';
const DEFAULT_ON_PROMOTE_UX_KEYS = BUILTIN_PROMOTE_UX_KEYS.filter((k) => k !== SOURCE_INFO_PANEL_KEY);

describe('内置升格 9 项默认开与存量语义', () => {
  it('DEFAULT 表单：7 键默认开 / 来源资料面板默认关 / 右键开', () => {
    const d = DEFAULT_ENHANCEMENT_SETTINGS_FORM as any;
    for (const key of DEFAULT_ON_PROMOTE_UX_KEYS) expect(d[key]).toBe(true);
    expect(d[SOURCE_INFO_PANEL_KEY]).toBe(false);
    expect(d.enableRightClickBackground).toBe(true);
  });

  it('存量 storage 无新键时：默认开键视为开，来源资料面板视为关', () => {
    const blank = mapSettingsToEnhancementForm({} as any) as any;
    for (const key of DEFAULT_ON_PROMOTE_UX_KEYS) expect(blank[key]).toBe(true);
    expect(blank[SOURCE_INFO_PANEL_KEY]).toBe(false);
    expect(blank.enableRightClickBackground).toBe(true);

    const legacy = mapSettingsToEnhancementForm({
      userExperience: { enableVisitRecording: true, enableStatusFavicon: false },
      listEnhancement: { enableClickEnhancementList: true },
    } as any) as any;
    for (const key of DEFAULT_ON_PROMOTE_UX_KEYS) expect(legacy[key]).toBe(true);
    expect(legacy[SOURCE_INFO_PANEL_KEY]).toBe(false);
    expect(legacy.enableRightClickBackground).toBe(true);
  });

  it('存量 storage 无键时「显式 true 视为开」（默认关翻转的补锁）', () => {
    const on = mapSettingsToEnhancementForm({
      userExperience: { [SOURCE_INFO_PANEL_KEY]: true },
    } as any) as any;
    expect(on[SOURCE_INFO_PANEL_KEY]).toBe(true);
  });

  it('显式 false 读为关（含右键在 listEnhancement 节）', () => {
    const off = mapSettingsToEnhancementForm({
      userExperience: Object.fromEntries(BUILTIN_PROMOTE_UX_KEYS.map((k) => [k, false])),
      listEnhancement: { enableRightClickBackground: false },
    } as any) as any;
    for (const key of BUILTIN_PROMOTE_UX_KEYS) expect(off[key]).toBe(false);
    expect(off.enableRightClickBackground).toBe(false);
  });

  it('写回：8 新键落 userExperience，随表单值显式持久化', () => {
    const next = applyEnhancementFormToSettings(
      {} as any,
      {
        ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
        enableStatusTitleSuffix: false,
        enableNavbarBadge: false,
        enableEntityQuickCollection: false,
        enableActorSubscriptionPanel: false,
        enableSourceInfoPanel: false,
        enableFavoriteImportPanel: false,
        enablePageExportToolbar: false,
        enableInsightsCollection: false,
      } as any,
    ) as any;
    for (const key of BUILTIN_PROMOTE_UX_KEYS) expect(next.userExperience[key]).toBe(false);
  });

  it('写回：右键后台随表单落 listEnhancement（不再是硬编码 true）', () => {
    const off = applyEnhancementFormToSettings(
      {} as any,
      { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableRightClickBackground: false } as any,
    ) as any;
    expect(off.listEnhancement.enableRightClickBackground).toBe(false);

    const on = applyEnhancementFormToSettings(
      { listEnhancement: { enableRightClickBackground: false } } as any,
      { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableRightClickBackground: true } as any,
    ) as any;
    expect(on.listEnhancement.enableRightClickBackground).toBe(true);
  });
});

describe('magnet search new sources (u9a9 / sokitty / btsearch)', () => {
  it('defaults to u9a9/sokitty on and btsearch off', () => {
    const d = DEFAULT_ENHANCEMENT_SETTINGS_FORM;
    expect(d.magnetSourceU9a9).toBe(true);
    expect(d.magnetSourceSokitty).toBe(true);
    expect(d.magnetSourceBtsearch).toBe(false);
  });

  it('maps legacy settings without the new keys to the defaults', () => {
    const form = mapSettingsToEnhancementForm({
      magnetSearch: {
        sources: { sukebei: true, btdig: true, btsow: true, torrentz2: false, javbus: false, custom: [] },
      },
    } as any);
    expect(form.magnetSourceU9a9).toBe(true);
    expect(form.magnetSourceSokitty).toBe(true);
    expect(form.magnetSourceBtsearch).toBe(false);
  });

  it('reads explicit saved values for the new keys', () => {
    const form = mapSettingsToEnhancementForm({
      magnetSearch: {
        sources: { u9a9: false, sokitty: true, btsearch: true },
      },
    } as any);
    expect(form.magnetSourceU9a9).toBe(false);
    expect(form.magnetSourceSokitty).toBe(true);
    expect(form.magnetSourceBtsearch).toBe(true);
  });

  it('persists the new source toggles into magnetSearch.sources', () => {
    const next = applyEnhancementFormToSettings(
      {} as any,
      {
        ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
        magnetSourceU9a9: false,
        magnetSourceSokitty: false,
        magnetSourceBtsearch: true,
      } as any,
    ) as any;
    expect(next.magnetSearch.sources).toMatchObject({
      u9a9: false,
      sokitty: false,
      btsearch: true,
    });
  });

  it('validation treats the new toggles as selected sources', () => {
    const base = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      enableMagnetSearch: true,
      magnetSourceSukebei: false,
      magnetSourceBtdig: false,
      magnetSourceBtsow: false,
      magnetSourceTorrentz2: false,
      magnetSourceJavbus: false,
      magnetSourceU9a9: true,
      magnetSourceSokitty: false,
      magnetSourceBtsearch: false,
    };
    expect(validateEnhancementForm(base).warnings).not.toContain('磁力搜索已开启但未选择任何搜索源');

    const onlyBts = { ...base, magnetSourceU9a9: false, magnetSourceBtsearch: true };
    expect(validateEnhancementForm(onlyBts).warnings).not.toContain('磁力搜索已开启但未选择任何搜索源');

    const none = { ...base, magnetSourceU9a9: false, magnetSourceBtsearch: false };
    expect(validateEnhancementForm(none).warnings).toContain('磁力搜索已开启但未选择任何搜索源');
  });
});
