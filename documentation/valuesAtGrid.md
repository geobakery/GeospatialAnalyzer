# ValuesAtGrid - API Call

In this document we will describe important and good-to-know facts about the valuesAtGrid service.

## Functionality

Returns values of a grid that is covered by the transferred geometry.

If `decimalPlaces` is configured for the topic or the source (see [Value metadata in responses](#value-metadata-in-responses)), the returned values are rounded to this number of decimal places. This applies to the value of a Point, to every `value` of the `valueProfile` of a LineString and to `min`, `max`, `sum`, `mean` and `stddev` of `valueStats`. Otherwise the values are returned unrounded.

For a **Point**, the service returns the value at the given location.

For a **LineString**, the service samples points along the line at 10-meter intervals between the vertices. The value is retrieved at each point's location (vertices and interpolated). The results are returned as a profile, consisting of these points in order along the line. Each point includes its grid value, an indicator of whether it is a vertex, its location and its chainage (distance along the line) in meters. In addition, the response provides statistics of the grid values (minimum, maximum, sum, mean, standard deviation, count of points, and the count of points with and without a value).

For a **Polygon**, the service calculates statistics of the cells, that are covered by the polygon.
It returns the minimum, maximum (and the locations where they occur), sum, mean, standard deviation, count of cells, and the count of cells with and without a value.
The Polygon must be valid (e.g. not self-intersecting). Invalid Polygons are rejected with HTTP 400.
The accuracy depends on the used PostGIS version (if parameter `touched` of ST_Clip is supported). A PostGIS version less than 3.5 excludes pixels where the center of the pixel is not covered by the Polygon (less accurate).

Raster sources must define a NoData value. Tiles that lie completely inside the Polygon are used without clipping, so cells without data would otherwise be counted as real values (e.g. -9999 in min, sum and mean).

All coordinates in the response (`location` in `valueProfile`, entries of `minLocations` and `maxLocations`) are `[x, y]` pairs in the requested `outSRS`.
Limits:
- A LineString longer than 50000 m (geodetic) is rejected with HTTP 400.
- `minLocations` and `maxLocations` contain at most 100 locations each (sorted by x, then y), even if more pixels share the extreme value.

## Examples

Post-call http://localhost:3000/v2/valuesAtPoint with JSON body:

### Point

#### Request

```json
{
  "inputGeometries": [
    {
      "type": "Feature",
      "geometry": {
        "type": "Point",
        "coordinates": [13.7795, 51.0303]
      },
      "properties": {
        "name": "example"
      }
    }
  ],
  "topics": ["hoehe_r"],
  "returnGeometry": false,
  "outputFormat": "geojson",
  "outSRS": 4326
}
```

#### Response

```json
[
  {
    "type": "Feature",
    "geometry": null,
    "properties": {
      "__name": "gelaendehoehe_dgm",
      "height": 115.64,
      ...
    }
  },
  {
    "type": "Feature",
    "geometry": null,
    "properties": {
      "__name": "oberflaechenhoehe_dom",
      "height": 127.57,
      ...
    }
  }
]
```

### LineString

#### Request

```json
{
  "inputGeometries": [
    {
      "type": "Feature",
      "geometry": {
        "type": "LineString",
        "coordinates": [
          [13.786, 51.062],
          [13.788, 51.063]
        ]
      },
      "properties": {
        "name": "example"
      }
    }
  ],
  "topics": ["hoehe_r"],
  "returnGeometry": false,
  "outputFormat": "geojson",
  "outSRS": 4326
}
```

#### Response

```json
[
    {
        "type": "Feature",
        "geometry": null,
        "properties": {
            "__name": "gelaendehoehe_dgm",
            "valueStats": {
                "min": 371.95,
                "max": 372.64,
                "sum": 1116.84,
                "mean": 372.28,
                "stddev": 0.286,
                "count": 4,
                "countWithValue": 2,
                "countNoValue": 2
            },
            "valueProfile": [
                {
                    "index": 0,
                    "value": 371.947,
                    "isVertex": true,
                    "location": [
                        425975.81727102626,
                        5656520.40224206
                    ],
                    "chainageMeters": 0
                },
                {
                    "index": 1,
                    "value": null,
                    "isVertex": false,
                    "location": [
                        425984.64500116976,
                        5656525.094209471
                    ],
                    "chainageMeters": 10
                },
                ...
            ],
            ...
        }
    },
    {
        "type": "Feature",
        "geometry": null,
        "properties": {
            "__name": "oberflaechenhoehe_dom",
            "valueStats": {
                "min": 373.48,
                "max": 395.22,
                "sum": 1156.73,
                "mean": 385.57,
                "stddev": 9.040,
                "count": 4,
                "countWithValue": 2,
                "countNoValue": 2
            },
            "valueProfile": [
                {
                    "index": 0,
                    "value": 395.223,
                    "isVertex": true,
                    "location": [
                        435975.81727102626,
                        5656520.40224206
                    ],
                    "chainageMeters": 0
                },
                {
                    "index": 1,
                    "value": null,
                    "isVertex": false,
                    "location": [
                        435975.81727102626,
                        5656520.40224206
                    ],
                    "chainageMeters": 10
                },
                ...
            ],
            ...
        }
    }
]
```

### Polygon

#### Request

```json
{
  "inputGeometries": [
    {
      "type": "Feature",
      "geometry": {
        "type": "Polygon",
        "coordinates": [
          [
            [13.786, 51.062],
            [13.788, 51.062],
            [13.788, 51.063],
            [13.786, 51.063],
            [13.786, 51.062]
          ]
        ]
      },
      "properties": {
        "name": "example"
      }
    }
  ],
  "topics": ["hoehe_r"],
  "returnGeometry": false,
  "outputFormat": "geojson",
  "outSRS": 4326
}
```

#### Response

```json
[
    {
        "type": "Feature",
        "geometry": null,
        "properties": {
            "__name": "gelaendehoehe_dgm",
            "valueStats": {
                "min": 364.18,
                "max": 398.12,
                "sum": 4540097.42,
                "mean": 377.14,
                "stddev": 7.874,
                "count": 24096,
                "countWithValue": 12038,
                "countNoValue": 12058,
                "maxLocations": [
                  {
                      "type": "Point",
                      "coordinates": [
                          13.944565527507706,
                          51.054653470232495
                      ]
                  }
                ],
                "minLocations": [
                  {
                      "type": "Point",
                      "coordinates": [
                          13.954115412394572,
                          51.05699649430381
                      ]
                  }
                ]
            },
            ...
        }
    },
    {
        "type": "Feature",
        "geometry": null,
        "properties": {
            "__name": "oberflaechenhoehe_dom",
            "valueStats": {
                "min": 364.40,
                "max": 426.77,
                "sum": 4745363.54,
                "mean": 393.38,
                "stddev": 14.894,
                "count": 24096,
                "countWithValue": 12063,
                "countNoValue": 12033,
                "maxLocations": [
                  {
                      "type": "Point",
                      "coordinates": [
                          13.844565527507706,
                          51.054653470232495
                      ]
                  }
                ],
                "minLocations": [
                  {
                      "type": "Point",
                      "coordinates": [
                          13.854115412394572,
                          51.05699649430381
                      ]
                  }
                ]
            },
            ...
        }
    }
]
```

### EsriJSON Point

#### Request

```json
{
  "inputGeometries": [
    {
      "geometry": {
        "x": 414418,
        "y": 5653903,
        "spatialReference": {
          "wkid": 25833
        }
      },
      "attributes": {
        "name": "testname"
      }
    }
  ],
  "topics": ["hoehe_r"],
  "returnGeometry": false,
  "outputFormat": "esrijson",
  "outSRS": 25833
}
```

#### Response

```json
[
  {
    "attributes": {
      "__name": "gelaendehoehe_dgm",
      "height": 115.63,
      ...
    }
  },
  {
    "attributes": {
      "__name": "oberflaechenhoehe_dom",
      "height": 128.80,
      ...
    }
  }
]
```

### EsriJSON LineString

#### Request

```json
{
  "inputGeometries": [
    {
      "geometry": {
        "paths": [
          [
            [414418, 5653903],
            [414560, 5654015],
            [414700, 5654100]
          ]
        ],
        "spatialReference": {
          "wkid": 25833
        }
      },
      "attributes": {
        "name": "testname"
      }
    }
  ],
  "topics": ["hoehe_r"],
  "returnGeometry": false,
  "outputFormat": "esrijson",
  "outSRS": 25833
}
```

#### Response

```json
[
  {
    "attributes": {
      "__name": "gelaendehoehe_dgm",
      "valueStats": {
        "min": 371.94,
        "max": 372.64,
        "sum": 1116.84,
        "mean": 372.28,
        "stddev": 0.286,
        "count": 4,
        "countWithValue": 2,
        "countNoValue": 2
      },
      "valueProfile": [
        {
          "index": 0,
          "value": 371.94,
          "isVertex": true,
          "location": [
                        425975.81727102626,
                        5656520.40224206
                    ],
          "chainageMeters": 0
        },
        {
          "index": 1,
          "value": null,
          "isVertex": false,
          "location": [
                        425984.64500116976,
                        5656525.094209471
                    ],
          "chainageMeters": 10
        },
        ...
      ],
      ...
    }
  },
  {
    "attributes": {
      "__name": "oberflaechenhoehe_dom",
      "valueStats": {
        "min": 373.48,
        "max": 395.22,
        "sum": 1156.73,
        "mean": 385.57,
        "stddev": 9.040,
        "count": 4,
        "countWithValue": 2,
        "countNoValue": 2
      },
      "valueProfile": [
        {
          "index": 0,
          "value": 395.22,
          "isVertex": true,
          "location": [
                        435975.81727102626,
                        5656520.40224206
                    ],
          "chainageMeters": 0
        },
        {
          "index": 1,
          "value": null,
          "isVertex": false,
          "location": [
                        435984.64500116976,
                        5656525.094209471
                    ],
          "chainageMeters": 10
        },
        ...
      ],
      ...
    }
  }
]
```

### EsriJSON Polygon

#### Request

```json
{
  "inputGeometries": [
    {
      "geometry": {
        "rings": [
          [
            [414418, 5653903],
            [414560, 5653903],
            [414560, 5654100],
            [414418, 5654100],
            [414418, 5653903]
          ]
        ],
        "spatialReference": {
          "wkid": 25833
        }
      },
      "attributes": {
        "name": "testname"
      }
    }
  ],
  "topics": ["hoehe_r"],
  "returnGeometry": false,
  "outputFormat": "esrijson",
  "outSRS": 25833
}
```

#### Response

```json
[
  {
    "attributes": {
      "__name": "gelaendehoehe_dgm",
      "valueStats": {
        "min": 364.18,
        "max": 398.12,
        "sum": 4540097.42,
        "mean": 377.14,
        "stddev": 7.874,
        "count": 24096,
        "countWithValue": 12038,
        "countNoValue": 12058,
        "maxLocations": [
          {
              "type": "Point",
              "coordinates": [
                  13.944565527507706,
                  51.054653470232495
              ]
          }
        ],
        "minLocations": [
          {
              "type": "Point",
              "coordinates": [
                  13.954115412394572,
                  51.05699649430381
              ]
          }
        ]
      },
      ...
    }
  },
  {
    "attributes": {
      "__name": "oberflaechenhoehe_dom",
      "valueStats": {
        "min": 364.40,
        "max": 426.77,
        "sum": 4745363.54,
        "mean": 393.38,
        "stddev": 14.898,
        "count": 24096,
        "countWithValue": 12063,
        "countNoValue": 12033,
        "maxLocations": [
          {
              "type": "Point",
              "coordinates": [
                  13.844565527507706,
                  51.054653470232495
              ]
          }
        ],
        "minLocations": [
          {
              "type": "Point",
              "coordinates": [
                  13.854115412394572,
                  51.05699649430381
              ]
          }
        ]
      },
      ...
    }
  }
]
```

## Value metadata in responses

- Each returned feature may include three optional properties with value metadata. This is particularly useful for metadata descriptions of elevation data using interface `valuesAtGrid`.
  - `__unit`: unit of the value (e.g. "m", "cm").
  - `__decimalPlaces`: number of decimal places the value was rounded to (e.g. `2`). Only present if `decimalPlaces` is configured. A JSON number carries no trailing zeros (`248.90` is read as `248.9`), so clients can use this property to display the value with a fixed number of decimal places.
  - `__verticalDatum`: vertical datum of the value (e.g. "DHHN2016")

- Metadata comes from the configuration in `topic.json` as follows:
  - topic-level metadata:
    ```json
    {
      "__topicsConfig__": [
        ...
        {
          "identifiers": ["sn_hoehe_r", "hoehe_r"],
          ...
          "__valueMetadata__": {
            "unit": "m",
            "decimalPlaces": 1,
            "verticalDatum": "DHHN2016"
          }
          ...
        }
        ...
      ]
    }
    ```
  - **or** per-source properties:
    ```json
    {
      "__topicsConfig__": [
        ...
        {
          "identifiers": ["sn_hoehe_r", "hoehe_r"],
          ...
          "__source__": {
            "name": "gelaendehoehe_dgm",
            ...
            "unit": "m",
            "decimalPlaces": 1,
            "verticalDatum": "DHHN2016"
          }
          ...
        }
        ...
      ]
    }
    ```

  If a per-source property is present, it overrides the corresponding topic-level metadata.
  
  `decimalPlaces` must be an integer between 0 and 15. `0` is a valid value (rounding to whole numbers).

  You can also take a look at the provided `topic.json` in the topic `hoehe_r`. The properties are defined at the topic-level here.

## Known Limitations - Not planned to implement

- Unsupported geo-types in GeoJSON
  - MultiPolygon
  - MultiLineString
  - MultiPoint
  - GeometryCollection
