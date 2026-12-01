<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AssetProvenance } from '../../../../shared/assets'
import type { AssetPlace } from '../../composables/files/assets'
import { placeNamesOf } from '../../composables/workspace/window-place'
import { namesBeside, provenanceIcons, provenanceNames } from '../../utils/files/provenance'
import PlaceLink from '../PlaceLink.vue'

// How an Asset, or one version of a file, came into Canvas: the kind of write, the version it
// restored, and the connection and window it came from unless the place beside it says them. The
// tooltip says all of it, with the path it was read from.
const props = defineProps<{ provenance: AssetProvenance; place?: AssetPlace }>()
const { t } = useI18n()
const kind = computed(() => t(`assets.provenance.${props.provenance.kind}`))
const restored = computed(() =>
  props.provenance.restoredFrom
    ? t('assets.provenance.restored', { version: props.provenance.restoredFrom })
    : '',
)
const label = computed(() =>
  [
    kind.value,
    restored.value,
    namesBeside(props.provenance, props.place && placeNamesOf(props.place)),
  ]
    .filter(Boolean)
    .join(' · '),
)
const details = computed(() =>
  [kind.value, restored.value, provenanceNames(props.provenance), props.provenance.path]
    .filter(Boolean)
    .join(' · '),
)
</script>

<template>
  <PlaceLink
    :icon="provenanceIcons[provenance.kind]"
    :label="label"
    :title="details"
    :data-provenance="provenance.kind"
  />
</template>
