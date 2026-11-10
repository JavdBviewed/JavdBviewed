/** @file index.ts @description 多站点本地资料公开入口 @module features/workMetadata */
export { createLocalMovieService } from './localMovieService';
export { createMovieStatusController } from './content/movieStatusPanel';

export { createMovieCardStatusController } from './content/movieStatusCards';
export { createSourceMovieCaptureController } from './content/sourceMovieCapture';

export { createCollectionFavoriteController } from './content/collectionFavoritePanel';

export { sourceMovieFromSnapshot } from './sourceMovieInput';

export { projectSourceFields } from './sourceProjection';
