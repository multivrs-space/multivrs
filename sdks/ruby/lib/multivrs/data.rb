# frozen_string_literal: true

require "time"
require "uri"

module Multivrs
  # Your database: tables, documents and your functions.
  class Data
    def initialize(link, url, key, token = nil)
      @link = link
      @url = url.chomp("/")
      @key = key
      @token = token
    end

    def inspect = "#<Multivrs::Data #{@url}>"

    # The same database as the person whose access token this is, under your rules.
    def as_user(token) = Data.new(@link, @url, @key, token)
    def table(name) = Table.new(self, Link.escape(name))
    def documents(collection) = Collection.new(self, "documents/#{Link.escape(collection)}")

    # Run one of your functions: run("messages.send", room: "1", body: "Hi")
    def run(function, args = {}, **named)
      call("POST", "functions/#{Link.escape(function)}", body: { **args, **named })["data"]
    end

    # Changes to documents that all happen, or none do. At most 100.
    #
    #   batch([{ do: "create", collection: "logs", data: { text: "Hi" } }])
    def batch(changes)
      call("POST", "documents/~batch", body: changes) unless changes.empty?
      nil
    end

    # @api private
    def call(method, path, steps = [], body: nil)
      headers = { "x-api-key" => @key }
      headers["authorization"] = "Bearer #{@token}" if @token
      @link.call(method, "#{@url}/v1/#{path}", query: steps, body:, headers:, raise_as: DataError)
    end
  end

  # A question. Each step gives a new one, so any can be kept.
  class Asking
    include Enumerable

    def initialize(data, path, filters = [], shape = {})
      @data = data
      @path = path
      @filters = filters
      @shape = shape
    end

    def inspect = "#<#{self.class} #{@path}>"

    protected

    attr_reader :path

    def filter_by(filter, name = "filter") = self.class.step(@data, @path, [*@filters, [name, filter]], @shape)
    def shape(name, value) = self.class.step(@data, @path, @filters, @shape.merge(name => value.to_s))
    def steps = @filters + @shape.to_a
  end
  private_constant :Asking

  # Some rows of a table.
  class Query < Asking
    def self.step(...) = Query.new(...)

    # `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like` or `ilike`.
    def where(column, operator, value) = filter_by("#{column}.#{operator}.#{text(value)}")
    def where_in(column, values) = filter_by("#{column}.in.#{JSON.generate(values.map { |one| text(one) })}")
    def where_null(column) = filter_by("#{column}.is.null")
    def where_not_null(column) = filter_by("#{column}.is.not_null")

    # Rows for which at least one is so: where_any(["id", "in", [1, 2]], ["paid", "is", nil])
    def where_any(*tests)
      texts = tests.map do |column, operator, value|
        value = operator == "in" ? JSON.generate(value.map { |one| text(one) }) : text(value.nil? ? "null" : value)
        "#{column}.#{operator}.#{value}"
      end
      filter_by(JSON.generate(texts), "any")
    end

    # Rows with all these words in these columns, best first. The last may be half typed.
    def search(words, *columns) = filter_by(JSON.generate([words, columns]), "search")

    # Closest first to this vector, by a column that holds vectors.
    def near(column, vector) = shape("near", JSON.generate([column, vector]))

    # Each row with those of another table that a foreign key joins to it. Give
    # a query to say which: with(data.table("items").order("price"), as: "lines").
    # `by` is the key's column, where there are several; `many` is for a table
    # that points at itself: the rows that point at this one.
    def with(other, as: nil, by: nil, many: false)
      other = @data.table(other) if other.is_a?(String)
      one = { table: URI.decode_uri_component(other.path), called: as, by:, many:, query: URI.encode_www_form(other.steps) }
      shape("with", JSON.generate([*JSON.parse(@shape["with"] || "[]"), one]))
    end

    # Numbers about the rows, one answer for each different `by`:
    # totals(by: ["status"], count: true, sum: ["price"])
    def totals(**what) = @data.call("GET", @path, [*@filters, ["totals", JSON.generate(what)]])["data"]

    # Again for a second column, for rows where the first is the same.
    def order(column, direction = "asc") = shape("order", [@shape["order"], "#{column}.#{direction}"].compact.join(","))

    # At most 1,000, which is also what you get without it.
    def limit(rows) = shape("limit", rows)
    def offset(rows) = shape("offset", rows)

    # The rows, with only some columns if you name them.
    def rows(*columns)
      only = columns.empty? ? [] : [["select", columns.join(",")]]
      @data.call("GET", @path, steps + only)["data"]
    end

    def each(&) = rows.each(&)
    def first = limit(1).rows.first
    def count = @data.call("GET", @path, @filters + [%w[limit 0], %w[count true]])["count"]

    # Change the rows. Needs a `where`. Returns how many changed.
    def update(**changes) = @data.call("PATCH", @path, @filters, body: changes)["count"]

    # Delete the rows. Needs a `where`. Returns how many there were.
    def delete = @data.call("DELETE", @path, @filters)["count"]

    private

    def text(value) = value.respond_to?(:iso8601) ? value.iso8601(*([6] if value.is_a?(Time))) : value.to_s
  end

  # All of a table's rows.
  class Table < Query
    # Add a row, or a list of them. Returns how many.
    def insert(rows) = @data.call("POST", @path, body: rows)["count"]

    # Add one row and get it back, with what the database filled in.
    def create(**row) = @data.call("POST", @path, [%w[select *]], body: row)["data"].first

    # Add rows, or change those already there by these columns.
    def upsert(rows, by:) = @data.call("POST", @path, [["on_conflict", Array(by).join(",")]], body: rows)["count"]
  end

  # `next` goes to `after`, for the next page. nil at the end.
  Page = Struct.new(:documents, :next)

  # Some of a collection's documents. `each` goes through every one, a page at
  # a time, however many there are.
  class DocumentQuery < Asking
    def self.step(...) = DocumentQuery.new(...)

    # `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` or `contains`. A field inside
    # another is "author.name".
    def where(field, operator, value) = filter_by(JSON.generate([field, operator, value]))
    def order(field, direction = "asc") = shape("order", "#{field}.#{direction}")

    # At most 1,000; 100 without it.
    def limit(documents) = shape("limit", documents)
    def after(cursor) = shape("after", cursor)

    # Documents with these words, best first, each with its "_score".
    def search(words) = shape("search", words)

    # Those whose vector is closest, closest first. With `search`, both count.
    def near(field, vector) = shape("near", JSON.generate([field, vector]))

    def page
      body = @data.call("GET", @path, steps)
      Page.new(body["data"], body["next"])
    end

    def list = page.documents
    def first = limit(1).list.first

    def each(&block)
      return enum_for(:each) unless block

      query = self
      while query
        page = query.page
        page.documents.each(&block)
        query = page.next && query.after(page.next)
      end
    end
  end

  # `version:` anywhere: only if the document is still at it, or a "conflict".
  class Collection < DocumentQuery
    # DataError with the code "not_found" if it isn't there.
    def get(id) = one("GET", id)

    # Add one, with an `_id` of your own if you like.
    def create(**body) = @data.call("POST", @path, body:)["data"]

    # Replace the whole document, or make it if it isn't there.
    def set(id, body, version: nil) = one("PUT", id, body, version)

    # Changes made where the document is, so two people's don't undo each other.
    def update(id, set: nil, increment: nil, push: nil, remove: nil, version: nil)
      one("PATCH", id, { set:, increment:, push:, remove: }.compact, version)
    end

    def delete(id, version: nil)
      one("DELETE", id, nil, version)
      nil
    end

    private

    def one(method, id, body = nil, version = nil)
      steps = version ? [["version", version]] : []
      @data.call(method, "#{@path}/#{Link.escape(id)}", steps, body:)["data"]
    end
  end
end
