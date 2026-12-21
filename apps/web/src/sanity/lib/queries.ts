import { defineQuery } from "next-sanity";

export const faqsQuery = defineQuery(`
  *[_type == "faq" && (!defined($page) || page == "all" || page == $page)] | order(order asc) {
    _id,
    question,
    answer,
    "category": category->title,
    page,
    order
  }
`);

export const pricingComparisonQuery = defineQuery(`
  *[_type == "pricingComparison"][0] {
    _id,
    _type,
    title,
    description,
    searchPlaceholder,
    plans[] {
      _key,
      _type,
      key,
      name,
      description
    },
    sections[] {
      _key,
      _type,
      slug,
      title,
      description,
      items[] {
        _key,
        _type,
        title,
        name,
        description,
        implementationStatus,
        values[] {
          _key,
          _type,
          planKey,
          kind,
          value,
          note
        },
        features[] {
          _key,
          _type,
          name,
          description,
          implementationStatus,
          values[] {
            _key,
            _type,
            planKey,
            kind,
            value,
            note
          }
        }
      }
    }
  }
`);

export const templateCategoriesQuery = defineQuery(`
  *[_type == "templateCategory"] | order(title asc) {
    _id,
    title
  }
`);

export const templateStacksQuery = defineQuery(`
  *[_type == "templateStack"] | order(name asc) {
    _id,
    name,
    "iconUrl": icon.asset->url
  }
`);

export const publishedTemplatesQuery = defineQuery(`
  *[_type == "template" && status == "published"] | order(_createdAt desc) {
    _id,
    name,
    description,
    "category": category->title,
    "stack": stack[]->name,
    price,
    previewUrl,
    coverImage,
    "imageUrl": coverImage.asset->url,
    sellerId,
    likes,
    views
  }
`);

/**
 * Everything about a published template except its counters. Cached for a long
 * time and refreshed only when a seller changes the document.
 */
export const publishedTemplateContentQuery = defineQuery(`
  *[_type == "template" && status == "published"] | order(_createdAt desc) {
    _id,
    name,
    description,
    "category": category->title,
    "stack": stack[]->name,
    price,
    previewUrl,
    coverImage,
    "imageUrl": coverImage.asset->url,
    sellerId
  }
`);

/** Just the like and view counters, which change far more often than content. */
export const publishedTemplateStatsQuery = defineQuery(`
  *[_type == "template" && status == "published"] {
    _id,
    likes,
    views
  }
`);

/**
 * Every real template belonging to one seller, at any review status.
 * Opening the composer creates an empty placeholder document, so listings that
 * were never named are left out.
 */
export const sellerTemplatesQuery = defineQuery(`
  *[_type == "template" && sellerId == $sellerId && defined(name) && name != ""] | order(_createdAt desc) {
    _id,
    name,
    description,
    price,
    status,
    previewUrl,
    githubRepository,
    "categoryId": category->_id,
    "stackIds": stack[]->_id,
    "stack": stack[]->name,
    "imageUrl": coverImage.asset->url
  }
`);

/**
 * A page has a version for each SDK when its code, cards or sections change
 * with the reader's SDK.
 */
const PER_SDK = `"perSdk": count(body[_type in ["sdkCode", "sdkSection"]]) > 0 || count(body[_type == "cardGrid" && count(items[count(showFor) > 0]) > 0]) > 0`;

export const docsNavigationQuery = defineQuery(`
  *[_type == "docCategory"] | order(order asc) {
    _id,
    _type,
    _updatedAt,
    title,
    "slug": slug.current,
    icon,
    order,
    section,
    description,
    "items": *[_type == "docPage" && references(^._id) && !defined(parent)] | order(order asc) {
      _id,
      _type,
      _updatedAt,
      title,
      "slug": slug.current,
      badge,
      order,
      icon,
      section,
      summary,
      sdks,
      ${PER_SDK},
      "children": *[_type == "docPage" && parent._ref == ^._id] | order(order asc) {
        _id,
        _type,
        _updatedAt,
        title,
        "slug": slug.current,
        badge,
        order,
        icon,
        summary,
        sdks,
        ${PER_SDK}
      }
    }
  }
`);

export const docPageBySlugQuery = defineQuery(`
  *[_type == "docPage" && slug.current == $slug][0] {
    _id,
    _type,
    _updatedAt,
    title,
    "slug": slug.current,
    summary,
    badge,
    icon,
    body,
    ${PER_SDK},
    category->{ _id, _type, title, "slug": slug.current },
    parent->{ _id, _type, title, "slug": slug.current }
  }
`);

export const allDocPageSlugsQuery = defineQuery(`
  *[_type == "docPage" && defined(slug.current)]{
    "slug": slug.current,
    ${PER_SDK}
  }
`);

export const mailQuickstartsQuery = defineQuery(`
  *[_type == "mailQuickstart"] | order(order asc) {
    _id,
    title,
    "slug": slug.current,
    category,
    order,
    summary,
    installCommand,
    filename,
    codeLanguage,
    codeSnippet,
    language->{
      _id,
      name,
      "slug": slug.current,
      "iconUrl": iconImage.asset->url,
      "iconUrlDark": iconImageDark.asset->url
    }
  }
`);

export const languagesQuery = defineQuery(`
  *[_type == "language"] | order(name asc) {
    _id,
    _type,
    _updatedAt,
    name,
    "slug": slug.current,
    "iconUrl": iconImage.asset->url,
    "iconUrlDark": iconImageDark.asset->url
  }
`);
