import { Router } from 'express';
import { getActiveMapsProvider, getFallbackMapsProvider, getMapsProviderStatus } from '../providers/maps/mapsProviderFactory.js';

const router = Router();

router.get('/autocomplete', async (req, res, next) => {
  try {
    const q = String(req.query.q || '');
    const provider = getActiveMapsProvider();
    let suggestions;
    try {
      suggestions = await provider.autocompleteDestinations(q);
    } catch {
      suggestions = await getFallbackMapsProvider().autocompleteDestinations(q);
    }
    return res.json({
      provider: getMapsProviderStatus().activeProvider,
      suggestions,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/geocode', async (req, res, next) => {
  try {
    const address = String(req.query.address || '');
    if (!address.trim()) {
      return res.status(400).json({ error: 'address query parameter is required.' });
    }
    const provider = getActiveMapsProvider();
    let location;
    try {
      location = await provider.geocodeDestination(address);
    } catch {
      location = await getFallbackMapsProvider().geocodeDestination(address);
    }
    if (!location) {
      return res.status(404).json({ error: 'Location could not be geocoded.' });
    }
    return res.json({
      provider: getMapsProviderStatus().activeProvider,
      location,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
