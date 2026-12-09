# Testing

In this document we will describe important and good-to-know facts about the testing options.
We distinguish between "unit tests" and "end-to-end tests" (e2e). Unit tests focus on testing isolated single functions.
While e2e testing focuses on the given input and the expected result of the complete feature.

## Prerequisite

You need an environment file `.env.test` on the top level of your project. You can use the default, if there is no need to change any parameter. The path to the test file is set in `test/dotenv-config.ts`.

## Installation

```bash
$ pnpm install
```

## Running the unit tests

Run all test cases in the project. Test cases are found by the `.spec.` file extension.

```bash
$ pnpm test
```

Watches on changes of your test files and starts testing after saving. All uncommitted tests are launched.
After the initial test, a menu will appear with filter option. e.g:
Press "p" and insert "general" to only watch and carry out test cases that contain the string "general".

```bash
$ pnpm test:watch
```

Testing menu: \
<img src="images/testing_menu.png" alt="Screenshot test menu" width="360"/>

Testing success: \
<img src="images/testing_success.png" alt="Screenshot test success"/>

Testing failure: \
<img src="images/testing_failure.png" alt="Screenshot test failure"/>

Testing failure detail: \
<img src="images/testing_failure_detail.png" alt="Screenshot test failure detail"/>

## Running the e2e tests

e2e tests work similar to the unit tests. Test cases are found by the `.e2e-spec.` file extension. They are stored
in the `test/` folder.

The e2e tests need a running PostgreSQL database with PostGIS and the sample data from `sql/data`, reachable with the settings in `.env.test`.
See the [Database section](../README.development.md#database) for the setup options.

To run all tests:

```bash
$ pnpm test:e2e
```

To run and watch:

```bash
$ pnpm test:e2e:watch
```

## Examples

Basic examples for unit tests are included in all modules and can be found with the `.spec.` file extension.
Most examples with comments are currently in `general.service.spec.ts`.

## Smoke requests

`test/smoke/` contains HTTP requests for a manual check of a running instance:

- `demo-data.http`: topics of the Compose dev setup
- `geosn-data.http`: topics that need the full GeoSN dataset

Set `@host` and `@version` at the top of the file.
With the [httpYac](https://httpyac.github.io/) VS Code extension, every request fails unless the response status is 200.

## Further reading

[NestJS testing docu](https://docs.nestjs.com/fundamentals/testing) \
[JEST docu](https://jestjs.io/docs/api)

## Known Limitations

- e2e tests use only a few topics of the sample data, mainly `kreis_f`, plus `gemeinde_f`, `flurstueck_f` and `hoehe_r`. The other topics are covered by the smoke requests only.
